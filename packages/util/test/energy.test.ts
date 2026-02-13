import { describe, expect, test } from "bun:test"
import { accumulateEnergy, getSessionEnergy, formatWh, type EnergyLike } from "../src/energy"

const measured = (overrides: Partial<EnergyLike> = {}): EnergyLike => ({
  wh: 1,
  kwh: 0.001,
  joules: 3.6,
  source: "measured",
  provider: "test",
  ...overrides,
})

describe("accumulateEnergy", () => {
  test("sums numeric fields from two energy values", () => {
    const a = measured({ wh: 2, kwh: 0.002, joules: 7.2 })
    const b = measured({ wh: 3, kwh: 0.003, joules: 10.8 })
    const result = accumulateEnergy(a, b)
    expect(result.wh).toBeCloseTo(5, 10)
    expect(result.kwh).toBeCloseTo(0.005, 10)
    expect(result.joules).toBeCloseTo(18, 10)
  })

  test("metadata comes from the second argument (newer value)", () => {
    const a = measured({ source: "estimated", provider: "plugin-a", method: "token-coeff" })
    const b = measured({ source: "measured", provider: "neuralwatt", method: "counter_exact" })
    const result = accumulateEnergy(a, b)
    expect(result.source).toBe("measured")
    expect(result.provider).toBe("neuralwatt")
    expect(result.method).toBe("counter_exact")
  })

  test("preserves undefined when both inputs lack a numeric field", () => {
    const a: EnergyLike = { source: "measured", wh: 5 }
    const b: EnergyLike = { source: "measured", wh: 3 }
    const result = accumulateEnergy(a, b)
    expect(result.wh).toBe(8)
    expect(result.kwh).toBeUndefined()
    expect(result.joules).toBeUndefined()
  })

  test("treats one-sided undefined as zero when the other has a value", () => {
    const a: EnergyLike = { source: "measured", wh: 5, kwh: 0.005 }
    const b: EnergyLike = { source: "measured", wh: 3 }
    const result = accumulateEnergy(a, b)
    expect(result.wh).toBe(8)
    expect(result.kwh).toBe(0.005) // 0.005 + 0
  })

  test("gCO2e is undefined when both inputs lack it", () => {
    const a = measured({ gCO2e: undefined })
    const b = measured({ gCO2e: undefined })
    const result = accumulateEnergy(a, b)
    expect(result.gCO2e).toBeUndefined()
  })

  test("gCO2e is summed when at least one input has it", () => {
    const a = measured({ gCO2e: undefined })
    const b = measured({ gCO2e: 0.5 })
    const result = accumulateEnergy(a, b)
    expect(result.gCO2e).toBe(0.5)
  })

  test("gCO2e is summed when both inputs have it", () => {
    const a = measured({ gCO2e: 0.3 })
    const b = measured({ gCO2e: 0.7 })
    const result = accumulateEnergy(a, b)
    expect(result.gCO2e).toBeCloseTo(1.0, 10)
  })

  test("preserves gridIntensity and raw from the second argument", () => {
    const a = measured({ gridIntensity: { value: 400, region: "us-east" } })
    const b = measured({
      gridIntensity: { value: 50, region: "eu-north", source: "EEA" },
      raw: { custom: true },
    })
    const result = accumulateEnergy(a, b)
    expect(result.gridIntensity).toEqual({ value: 50, region: "eu-north", source: "EEA" })
    expect(result.raw).toEqual({ custom: true })
  })
})

describe("getSessionEnergy", () => {
  const msg = (role: string, energy?: EnergyLike) => ({ role, energy })

  test("accumulates energy across assistant messages", () => {
    const messages = [
      msg("user"),
      msg("assistant", measured({ wh: 2, kwh: 0.002, joules: 7.2 })),
      msg("user"),
      msg("assistant", measured({ wh: 3, kwh: 0.003, joules: 10.8 })),
    ]
    const result = getSessionEnergy(messages)
    expect(result).toBeDefined()
    expect(result!.wh).toBeCloseTo(5, 10)
    expect(result!.kwh).toBeCloseTo(0.005, 10)
  })

  test("returns undefined when no assistant messages have energy", () => {
    const messages = [msg("user"), msg("assistant")]
    expect(getSessionEnergy(messages)).toBeUndefined()
  })

  test("returns undefined for empty message list", () => {
    expect(getSessionEnergy([])).toBeUndefined()
  })

  test("skips messages with wh=undefined", () => {
    const messages = [
      msg("assistant", { source: "measured" }),
      msg("assistant", measured({ wh: 5 })),
    ]
    const result = getSessionEnergy(messages)
    expect(result).toBeDefined()
    expect(result!.wh).toBe(5)
  })

  test("ignores user messages", () => {
    const messages = [
      msg("user", measured({ wh: 100 })),
      msg("assistant", measured({ wh: 1 })),
    ]
    const result = getSessionEnergy(messages)
    expect(result!.wh).toBe(1)
  })
})

describe("formatWh (re-exported)", () => {
  test("basic formatting works via re-export", () => {
    expect(formatWh(1500)).toBe("1.50 kWh")
    expect(formatWh(0.175)).toBe("175.0 mWh")
  })
})
