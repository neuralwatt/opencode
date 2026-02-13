import { describe, expect, test } from "bun:test"
import { formatWh } from "../src/energy"

describe("formatWh", () => {
  test("kWh range (>= 1000 Wh)", () => {
    expect(formatWh(1000)).toBe("1.00 kWh")
    expect(formatWh(1500)).toBe("1.50 kWh")
    expect(formatWh(25000)).toBe("25.00 kWh")
  })

  test("Wh range (1 <= wh < 1000)", () => {
    expect(formatWh(1)).toBe("1.00 Wh")
    expect(formatWh(2.5)).toBe("2.50 Wh")
    expect(formatWh(999.99)).toBe("999.99 Wh")
  })

  test("mWh range (0.001 <= wh < 1)", () => {
    expect(formatWh(0.001)).toBe("1.0 mWh")
    expect(formatWh(0.175)).toBe("175.0 mWh")
    expect(formatWh(0.5)).toBe("500.0 mWh")
    expect(formatWh(0.999)).toBe("999.0 mWh")
  })

  test("μWh range (< 0.001)", () => {
    expect(formatWh(0.00005)).toBe("50.0 μWh")
    expect(formatWh(0.0000001)).toBe("0.1 μWh")
    expect(formatWh(0.0009)).toBe("900.0 μWh")
  })

  test("zero", () => {
    expect(formatWh(0)).toBe("0 Wh")
  })

  test("returns dash for invalid inputs", () => {
    expect(formatWh(NaN)).toBe("\u2014")
    expect(formatWh(Infinity)).toBe("\u2014")
    expect(formatWh(-Infinity)).toBe("\u2014")
    expect(formatWh(-5)).toBe("\u2014")
  })

  test("boundary values", () => {
    // Exactly at kWh boundary
    expect(formatWh(1000)).toBe("1.00 kWh")
    // Just below kWh boundary
    expect(formatWh(999.99)).toBe("999.99 Wh")
    // Exactly at Wh boundary
    expect(formatWh(1)).toBe("1.00 Wh")
    // Just below Wh boundary
    expect(formatWh(0.999)).toBe("999.0 mWh")
    // Exactly at mWh boundary
    expect(formatWh(0.001)).toBe("1.0 mWh")
  })
})
