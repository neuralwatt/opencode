# Energy Tracking in OpenCode

This branch adds energy and carbon tracking to OpenCode. When you use a provider that reports energy consumption (like Neuralwatt or GreenPT), the data flows through to the UI, gets stored with messages, and is available to plugins.

Two energy providers are supported out of the box:

**Neuralwatt** sends energy as an SSE comment before the final `[DONE]` marker:
```
: energy {"energy_joules":1632,"energy_kwh":0.000453,"avg_power_watts":379.1,...}
data: [DONE]
```

**GreenPT** embeds energy in an `impact` field on response chunks:
```json
{"impact":{"energy":{"total":40433,"unit":"Wms"},"emissions":{"total":1,"unit":"ugCO2e"}}}
```

Both formats get normalized into a common `Energy` schema (Wh, kWh, joules, gCO2e, source, provider) and stored on each message.

## Two capture paths

The branch implements two independent approaches to capturing energy data, selectable via the `OPENCODE_ENERGY_CAPTURE` environment variable.

**Sniffer** (`"sniffer"`, the default) wraps the fetch response with a TransformStream that reads SSE bytes before the AI SDK sees them. It pulls out energy data and stashes it in a module-level Map, which `getUsage()` consumes when the request completes. This requires zero changes to the AI SDK. It works today, with any provider, as a side-channel.

**SDK** (`"sdk"`) patches the AI SDK so energy data flows through the typed pipeline. Two bun patches make this work: one on `@ai-sdk/provider-utils` to expose SSE comment callbacks, and one on `@ai-sdk/openai-compatible` to capture energy from both SSE comments and `impact` fields, then thread it into `providerMetadata.energy`. The fetch wrapper does nothing in this mode.

The sniffer proves you can capture energy data without any ecosystem changes. The SDK path shows what it looks like when the SDK natively supports `providerMetadata.energy`. Both produce identical results. Neither falls back to the other.

## Running it

From the `packages/opencode` directory:

```bash
# Sniffer path (default)
bun run dev

# SDK path
OPENCODE_ENERGY_CAPTURE=sdk bun run dev
```

Point OpenCode at a Neuralwatt provider and send a message. Energy should appear in the UI sidebar and context tooltip.

To verify which path is active, check the log at `~/.local/share/opencode/log/dev.log`:

```bash
grep "getUsage energy" ~/.local/share/opencode/log/dev.log
```

You'll see `path=sniffer` or `path=sdk` along with `found=true` and the provider name. For the sniffer path, you'll also see `captured energy` / `consumed energy` entries from the `energy.capture` service. Those entries should be absent in SDK mode.

## Where this diverges from the original proposal

The gist targets a vendored SDK path at `packages/opencode/src/provider/sdk/openai-compatible/`. We couldn't find that path in the current codebase. The closest match is `packages/opencode/src/provider/sdk/copilot/`, which appears to be GitHub Copilot-specific. All other OpenAI-compatible providers use the `@ai-sdk/openai-compatible` npm package, so in-tree patching wasn't an option for the general case.

We took two approaches instead. The sniffer sidesteps the SDK entirely by reading raw SSE bytes at the fetch level. The SDK approach uses bun's `patchedDependencies` to modify the npm packages at install time, achieving the same goal through a different mechanism.

A few other things ended up different from the gist. The processor turned out to be a single `create()` function rather than separate handlers, so energy hooks plug into the `finish-step` case directly. Energy lives as a top-level optional field on `StepFinishPart` and `AssistantMessage` rather than nested under `providerMetadata`. And OpenCode has a Zod-to-OpenAPI-to-TypeScript codegen pipeline, so schema changes require running `bun run script/build.ts` from `packages/sdk/js/` to regenerate client types.

## Patches (SDK path only)

**`@ai-sdk/provider-utils@3.0.20`** adds an `onComment` option to `parseJsonEventStream` and `createEventSourceResponseHandler`, which gets passed through to `EventSourceParserStream`. Without this, SSE comment lines (`: energy {...}`) are silently dropped before any parsing happens.

**`@ai-sdk/openai-compatible@1.0.32`** does four things: adds `.passthrough()` to the chunk Zod schema so `impact` fields survive validation, passes an `onComment` callback that captures Neuralwatt energy from SSE comments, extracts GreenPT energy from `impact` fields in the transform handler, and includes captured energy in `providerMetadata.energy` during the flush callback.

Both patches modify `dist/index.mjs` and `dist/index.js`. They're registered in the root `package.json` under `patchedDependencies` and applied automatically by `bun install`.

## Plugin hooks

Three hooks are available for plugins to interact with energy data:

`message.energy.estimate` fires when a provider doesn't include measured energy. A plugin can estimate energy based on token counts and model-specific coefficients. `message.energy` fires for all providers, letting plugins enhance the data (add grid intensity, calculate CO2, track session totals). `message.energy.updated` is a bus event published after energy is stored, so subscribers like the UI can react.

See `docs/examples/energy-plugin.ts` for a working example that estimates energy, enhances with grid intensity, and tracks session-level totals.

## Testing notes

The Neuralwatt path was tested end-to-end: energy data flows from the SSE stream through to the UI sidebar and context tooltip on both capture paths.

We were unable to complete end-to-end testing with GreenPT. The models available at the time (Devstral 2 123B, Qwen3 235B A22B, Llama 3.3 70B) had difficulty with OpenCode's tool-calling schemas, causing the agent loop to retry repeatedly rather than completing a clean response. We verified via `curl` that the GreenPT API returns `impact` data in both streaming and non-streaming modes, and confirmed that the response format matches what our parsing code expects. The GreenPT code path is covered by unit tests.

## Known gaps

Only English i18n strings were added. The other 14 locale files fall back to English for energy labels.

The Energy type is defined in three places: `MessageV2.Energy` (Zod, canonical), `EnergyData` (plugin package), and `EnergyLike` (util package). All are structurally identical and have "keep in sync" comments. For an upstream proposal, the plugin and util types should be derived from the Zod schema to avoid drift.

The sniffer path uses a process-global key (`__global__`) because `getUsage()` doesn't receive a sessionID. This is safe today because OpenCode processes one LLM request at a time per process, but would need to be reworked if request processing is ever parallelized.

The SDK patches are pinned to exact versions (`@ai-sdk/provider-utils@3.0.20`, `@ai-sdk/openai-compatible@1.0.32`). Any upstream update to these packages requires re-creating the patches.
