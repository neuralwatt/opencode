/**
 * Shared energy accumulation utilities.
 *
 * Used by the processor (step-level accumulation) and both UI layers
 * (session-level accumulation across messages) to avoid duplicated logic.
 */

/**
 * Structural type for energy data — compatible with MessageV2.Energy,
 * the SDK's generated Energy type, and the plugin EnergyData type.
 *
 * Canonical schema: packages/opencode/src/session/message-v2.ts (MessageV2.Energy Zod object).
 * Keep this shape in sync when the Zod schema changes.
 */
export type EnergyLike = {
  wh?: number
  kwh?: number
  joules?: number
  gCO2e?: number
  source: "measured" | "estimated"
  provider?: string
  method?: string
  gridIntensity?: { value: number; region: string; source?: string }
  raw?: Record<string, unknown>
}

/**
 * Sum two optional numeric values, preserving `undefined` when both are absent.
 */
function sumOptional(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined
  return (a ?? 0) + (b ?? 0)
}

/**
 * Merge two Energy values by summing numeric fields.
 * Metadata (source, provider, method, gridIntensity, raw) comes from `b` (the newer value).
 */
export function accumulateEnergy(a: EnergyLike, b: EnergyLike): EnergyLike {
  return {
    ...b,
    wh: sumOptional(a.wh, b.wh),
    kwh: sumOptional(a.kwh, b.kwh),
    joules: sumOptional(a.joules, b.joules),
    gCO2e: sumOptional(a.gCO2e, b.gCO2e),
  }
}

/**
 * Accumulate energy across all assistant messages in a session.
 * Used by both the web UI (session-context-metrics) and TUI (sidebar).
 *
 * Messages must have `role` and optional `energy` fields — compatible with
 * both the SDK's generated types and internal MessageV2 shapes.
 */
export function getSessionEnergy(
  messages: readonly { role: string; energy?: EnergyLike }[],
): EnergyLike | undefined {
  let energy: EnergyLike | undefined
  for (const msg of messages) {
    if (msg.role !== "assistant") continue
    const e = msg.energy
    if (e?.wh == null) continue
    energy = energy ? accumulateEnergy(energy, e) : { ...e }
  }
  return energy
}

/**
 * Format a watt-hour value with the appropriate metric prefix.
 *
 * Examples:
 *   formatWh(1500)    → "1.50 kWh"
 *   formatWh(2.5)     → "2.50 Wh"
 *   formatWh(0.175)   → "175.0 mWh"
 *   formatWh(0.00005) → "50.0 μWh"
 */
export function formatWh(wh: number): string {
  if (!Number.isFinite(wh) || wh < 0) return "\u2014"
  if (wh === 0) return "0 Wh"
  if (wh >= 1000) return (wh / 1000).toFixed(2) + " kWh"
  if (wh >= 1) return wh.toFixed(2) + " Wh"
  if (wh >= 0.001) return (wh * 1000).toFixed(1) + " mWh"
  return (wh * 1_000_000).toFixed(1) + " μWh"
}
