import { Log } from "@/util/log"
import type { MessageV2 } from "@/session/message-v2"

/**
 * Energy capture module for intercepting energy data from SSE streams.
 *
 * Supports two formats:
 * 1. Neuralwatt: SSE comments like `: energy {"energy_joules":1632,...}`
 * 2. GreenPT: `impact` field in response.completed data chunks
 *
 * Energy data is captured via a TransformStream that snoops on the response
 * body without modifying the stream that the AI SDK consumes.
 */
export namespace EnergyCapture {
  const log = Log.create({ service: "energy.capture" })

  // Store captured energy per session. Since OpenCode processes one LLM
  // request at a time per session, we only need to track one pending capture.
  const pending = new Map<string, MessageV2.Energy>()

  // Fallback store for when sessionID is not available (keyed by "global")
  const GLOBAL_KEY = "__global__"

  /**
   * Store captured energy data for later retrieval by the processor.
   */
  export function store(sessionID: string | undefined, energy: MessageV2.Energy) {
    const key = sessionID ?? GLOBAL_KEY
    log.info("captured energy", { key, source: energy.source, provider: energy.provider })
    pending.set(key, energy)
  }

  /**
   * Consume (read and delete) captured energy data.
   * Returns undefined if no energy was captured for this session.
   */
  export function consume(sessionID: string | undefined): MessageV2.Energy | undefined {
    const key = sessionID ?? GLOBAL_KEY
    const energy = pending.get(key)
    if (energy) {
      pending.delete(key)
      log.info("consumed energy", { key, source: energy.source })
    }
    return energy
  }

  /**
   * Discard any pending energy data for a session. Call this on request
   * failure or abort to prevent stale entries from leaking to a future request.
   */
  export function discard(sessionID: string | undefined) {
    const key = sessionID ?? GLOBAL_KEY
    if (pending.delete(key)) {
      log.info("discarded stale energy", { key })
    }
  }

  /**
   * Parse Neuralwatt energy SSE comment data into normalized Energy format.
   *
   * Input: {"energy_joules":1632,"energy_kwh":0.000453,"avg_power_watts":379.1,"duration_seconds":4.305,...}
   */
  export function parseNeuralwatt(data: Record<string, unknown>): MessageV2.Energy {
    const joules = typeof data.energy_joules === "number" ? data.energy_joules : undefined
    const kwh = typeof data.energy_kwh === "number" ? data.energy_kwh : undefined
    return {
      joules,
      kwh,
      wh: kwh !== undefined ? kwh * 1000 : joules !== undefined ? joules / 3600 : undefined,
      source: "measured",
      provider: "neuralwatt",
      method: typeof data.attribution_method === "string" ? data.attribution_method : undefined,
      raw: data,
    }
  }

  /**
   * Parse GreenPT impact data into normalized Energy format.
   *
   * Input: {"version":"20250922","inferenceTime":{"total":156,"unit":"ms"},
   *         "energy":{"total":40433,"unit":"Wms"},"emissions":{"total":1,"unit":"ugCO2e"}}
   */
  export function parseGreenPT(impact: Record<string, unknown>): MessageV2.Energy {
    const energy: MessageV2.Energy = {
      source: "measured",
      provider: "greenpt",
      raw: impact,
    }

    const impactEnergy = impact.energy as { total?: number; unit?: string } | undefined
    if (impactEnergy?.total !== undefined) {
      if (impactEnergy.unit === "Wms") {
        // Watt-milliseconds
        const wms = impactEnergy.total
        energy.wh = wms / 3_600_000
        energy.kwh = wms / 3_600_000_000
        energy.joules = wms / 1000
      }
    }

    const emissions = impact.emissions as { total?: number; unit?: string } | undefined
    if (emissions?.total !== undefined) {
      if (emissions.unit === "ugCO2e") {
        // Micrograms CO2 equivalent to grams
        energy.gCO2e = emissions.total / 1_000_000
      }
    }

    return energy
  }

  /**
   * Parse energy data from AI SDK providerMetadata.energy (SDK capture path).
   *
   * The patched @ai-sdk/openai-compatible package captures energy from both
   * SSE comments (Neuralwatt) and impact fields (GreenPT) and threads it
   * through providerMetadata.energy. This function normalizes that data
   * into the MessageV2.Energy format.
   */
  export function parseProviderMetadataEnergy(raw: Record<string, unknown>): MessageV2.Energy | undefined {
    // The SDK patch stores the energy object in the same format we'd produce
    // from parseNeuralwatt/parseGreenPT, so we just need to validate and
    // pass through the expected fields.
    const source = raw.source as string | undefined
    if (source !== "measured" && source !== "estimated") return undefined

    return {
      wh: typeof raw.wh === "number" ? raw.wh : undefined,
      kwh: typeof raw.kwh === "number" ? raw.kwh : undefined,
      joules: typeof raw.joules === "number" ? raw.joules : undefined,
      gCO2e: typeof raw.gCO2e === "number" ? raw.gCO2e : undefined,
      source,
      provider: typeof raw.provider === "string" ? raw.provider : undefined,
      method: typeof raw.method === "string" ? raw.method : undefined,
      raw: typeof raw.raw === "object" && raw.raw !== null ? (raw.raw as Record<string, unknown>) : undefined,
    }
  }

  /**
   * Create a Response wrapper that captures energy data from the SSE stream
   * without modifying the bytes that flow to the downstream consumer (AI SDK).
   *
   * This uses a TransformStream as a passthrough sniffer — all bytes are
   * forwarded unchanged, but we also decode and inspect SSE lines for
   * energy-related content.
   */
  export function wrapResponse(response: Response, sessionID?: string): Response {
    const body = response.body
    if (!body) return response

    const decoder = new TextDecoder()
    let buffer = ""

    const transform = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // Pass through unchanged
        controller.enqueue(chunk)

        // Decode and inspect for energy data
        const decoded = decoder.decode(chunk, { stream: true })
        buffer += decoded
        const lines = buffer.split("\n")
        buffer = lines.pop() || ""

        for (const line of lines) {
          // Neuralwatt: SSE comment with energy data
          if (line.startsWith(": energy ")) {
            try {
              const data = JSON.parse(line.slice(9))
              store(sessionID, parseNeuralwatt(data))
            } catch (e) {
              log.warn("failed to parse energy SSE comment", { error: String(e) })
            }
            continue
          }

          // GreenPT: impact field in data lines (quick string check avoids
          // JSON.parse on every SSE data line for non-GreenPT providers)
          if (line.startsWith("data: ") && line !== "data: [DONE]" && line.includes('"impact"')) {
            try {
              const parsed = JSON.parse(line.slice(6))
              if (parsed.impact && typeof parsed.impact === "object") {
                store(sessionID, parseGreenPT(parsed.impact))
              }
            } catch (e) {
              log.warn("failed to parse impact data line", { error: String(e) })
            }
          }
        }
      },
      flush() {
        // Check any remaining buffer for energy data
        if (buffer.startsWith(": energy ")) {
          try {
            const data = JSON.parse(buffer.slice(9))
            store(sessionID, parseNeuralwatt(data))
          } catch (e) {
            log.warn("failed to parse energy SSE comment (flush)", { error: String(e) })
          }
        } else if (buffer.startsWith("data: ") && buffer !== "data: [DONE]" && buffer.includes('"impact"')) {
          try {
            const parsed = JSON.parse(buffer.slice(6))
            if (parsed.impact && typeof parsed.impact === "object") {
              store(sessionID, parseGreenPT(parsed.impact))
            }
          } catch (e) {
            log.warn("failed to parse impact data line (flush)", { error: String(e) })
          }
        }
        buffer = ""
      },
    })

    return new Response(body.pipeThrough(transform), {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    })
  }
}
