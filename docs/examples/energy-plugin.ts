/**
 * Example energy enhancer plugin for OpenCode.
 *
 * Demonstrates:
 * - Custom energy estimation using model-specific coefficients
 * - Grid intensity enhancement based on region
 * - Session energy totals logging
 */
import type { Plugin } from "@opencode-ai/plugin"

// WARNING: These coefficients are approximate illustrative values for demonstration
// purposes only. They are NOT based on measured data. Real energy consumption varies
// significantly by hardware, datacenter, load, and other factors. For accurate energy
// data, use a provider that supplies measured values (e.g., Neuralwatt, GreenPT).
//
// Approximate energy coefficients per 1K tokens by model family (in Wh)
const MODEL_COEFFICIENTS: Record<string, { input: number; output: number }> = {
  "gpt-4": { input: 0.003, output: 0.012 },
  "gpt-4o": { input: 0.001, output: 0.004 },
  "gpt-3.5": { input: 0.0004, output: 0.0004 },
  "claude-3-opus": { input: 0.005, output: 0.015 },
  "claude-3-sonnet": { input: 0.002, output: 0.006 },
  "claude-3-haiku": { input: 0.0005, output: 0.001 },
  "claude-sonnet-4": { input: 0.002, output: 0.006 },
  "claude-opus-4": { input: 0.005, output: 0.015 },
  default: { input: 0.002, output: 0.006 },
}

// Grid carbon intensity values are approximate annual averages.
// For real-time grid data, consider integrating with electricityMap or similar APIs.
//
// Average grid carbon intensity by region (gCO2/kWh)
const GRID_INTENSITY: Record<string, { value: number; source: string }> = {
  "us-east": { value: 380, source: "eGrid 2023" },
  "us-west": { value: 250, source: "eGrid 2023" },
  "eu-west": { value: 270, source: "EEA 2023" },
  "eu-north": { value: 50, source: "EEA 2023" },
  "ap-northeast": { value: 450, source: "IEA 2023" },
  default: { value: 400, source: "IEA global average 2023" },
}

function getCoefficients(modelID: string) {
  for (const [prefix, coeff] of Object.entries(MODEL_COEFFICIENTS)) {
    if (prefix !== "default" && modelID.toLowerCase().includes(prefix)) {
      return coeff
    }
  }
  return MODEL_COEFFICIENTS.default
}

function getGridIntensity(region?: string) {
  if (region) {
    for (const [key, intensity] of Object.entries(GRID_INTENSITY)) {
      if (key !== "default" && region.toLowerCase().includes(key)) {
        return { ...intensity, region }
      }
    }
  }
  return { ...GRID_INTENSITY.default, region: region ?? "unknown" }
}

export const EnergyEnhancerPlugin: Plugin = async (ctx) => {
  // Track session energy totals
  const sessionTotals: Record<string, { wh: number; gCO2e: number; messages: number }> = {}

  return {
    // Estimate energy when the provider doesn't supply measured data
    "message.energy.estimate": async (input, output) => {
      const coeff = getCoefficients(input.modelID)
      const inputTokensK = input.tokens.input / 1000
      const outputTokensK = (input.tokens.output + input.tokens.reasoning) / 1000

      const wh = inputTokensK * coeff.input + outputTokensK * coeff.output

      output.energy = {
        wh,
        kwh: wh / 1000,
        joules: wh * 3.6,
        source: "estimated",
        provider: "energy-enhancer-plugin",
        method: "token-coefficient",
        raw: {
          coefficients: coeff,
          inputTokensK,
          outputTokensK,
        },
      }
    },

    // Enhance energy data with grid intensity and log totals
    "message.energy": async (input, output) => {
      // Add grid intensity if not already present
      if (!output.energy.gridIntensity) {
        const grid = getGridIntensity(input.region)
        output.energy.gridIntensity = grid
      }

      // Calculate CO2 if we have energy and grid intensity but no CO2 yet
      if (output.energy.kwh != null && output.energy.gridIntensity && output.energy.gCO2e == null) {
        output.energy.gCO2e = output.energy.kwh * output.energy.gridIntensity.value
      }

      // Accumulate session totals
      const key = input.sessionID
      if (!sessionTotals[key]) {
        sessionTotals[key] = { wh: 0, gCO2e: 0, messages: 0 }
      }
      sessionTotals[key].wh += output.energy.wh ?? 0
      sessionTotals[key].gCO2e += output.energy.gCO2e ?? 0
      sessionTotals[key].messages += 1

      // Store session totals in raw metadata
      output.energy.raw = {
        ...output.energy.raw,
        sessionTotals: { ...sessionTotals[key] },
      }
    },
  }
}
