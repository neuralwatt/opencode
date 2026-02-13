import { describe, expect, test, beforeEach } from "bun:test"
import { EnergyCapture } from "@/provider/energy"

describe("provider.energy", () => {
  describe("parseNeuralwatt", () => {
    test("parses valid input with all fields", () => {
      const data = {
        energy_joules: 631.75,
        energy_kwh: 0.000175486,
        avg_power_watts: 4655.7,
        duration_seconds: 0.361,
        attribution_method: "prorated_token_pool_weighted_multi_gpu_8",
        attribution_ratio: 0.3763,
      }
      const result = EnergyCapture.parseNeuralwatt(data)
      expect(result.source).toBe("measured")
      expect(result.provider).toBe("neuralwatt")
      expect(result.joules).toBe(631.75)
      expect(result.kwh).toBe(0.000175486)
      // wh derived from kwh (preferred over joules)
      expect(result.wh).toBeCloseTo(0.175486, 5)
      expect(result.method).toBe("prorated_token_pool_weighted_multi_gpu_8")
      expect(result.raw).toBe(data)
    })

    test("derives wh from kwh when both present", () => {
      const result = EnergyCapture.parseNeuralwatt({
        energy_joules: 3600,
        energy_kwh: 0.002,
      })
      // kwh takes precedence: 0.002 * 1000 = 2
      expect(result.wh).toBeCloseTo(2, 5)
    })

    test("derives wh from joules when kwh missing", () => {
      const result = EnergyCapture.parseNeuralwatt({
        energy_joules: 3600,
      })
      // 3600 / 3600 = 1
      expect(result.wh).toBeCloseTo(1, 5)
      expect(result.kwh).toBeUndefined()
    })

    test("wh is undefined when both joules and kwh missing", () => {
      const result = EnergyCapture.parseNeuralwatt({
        avg_power_watts: 100,
      })
      expect(result.wh).toBeUndefined()
      expect(result.joules).toBeUndefined()
      expect(result.kwh).toBeUndefined()
    })

    test("ignores non-number fields", () => {
      const result = EnergyCapture.parseNeuralwatt({
        energy_joules: "not a number",
        energy_kwh: null,
        attribution_method: 42,
      })
      expect(result.joules).toBeUndefined()
      expect(result.kwh).toBeUndefined()
      expect(result.wh).toBeUndefined()
      expect(result.method).toBeUndefined()
    })

    test("handles zero values", () => {
      const result = EnergyCapture.parseNeuralwatt({
        energy_joules: 0,
        energy_kwh: 0,
      })
      expect(result.joules).toBe(0)
      expect(result.kwh).toBe(0)
      expect(result.wh).toBe(0)
    })
  })

  describe("parseGreenPT", () => {
    test("parses valid input with energy and emissions", () => {
      const impact = {
        version: "20250922",
        inferenceTime: { total: 156, unit: "ms" },
        energy: { total: 40433, unit: "Wms" },
        emissions: { total: 1, unit: "ugCO2e" },
      }
      const result = EnergyCapture.parseGreenPT(impact)
      expect(result.source).toBe("measured")
      expect(result.provider).toBe("greenpt")
      // 40433 Wms → Wh: 40433 / 3600000
      expect(result.wh).toBeCloseTo(40433 / 3_600_000, 8)
      // 40433 Wms → kWh: 40433 / 3600000000
      expect(result.kwh).toBeCloseTo(40433 / 3_600_000_000, 11)
      // 40433 Wms → joules: 40433 / 1000
      expect(result.joules).toBeCloseTo(40.433, 3)
      // 1 ugCO2e → gCO2e: 1 / 1000000
      expect(result.gCO2e).toBeCloseTo(1 / 1_000_000, 10)
      expect(result.raw).toBe(impact)
    })

    test("handles missing energy field", () => {
      const result = EnergyCapture.parseGreenPT({
        emissions: { total: 100, unit: "ugCO2e" },
      })
      expect(result.wh).toBeUndefined()
      expect(result.kwh).toBeUndefined()
      expect(result.joules).toBeUndefined()
      expect(result.gCO2e).toBeCloseTo(100 / 1_000_000, 10)
    })

    test("handles missing emissions field", () => {
      const result = EnergyCapture.parseGreenPT({
        energy: { total: 1000, unit: "Wms" },
      })
      expect(result.wh).toBeCloseTo(1000 / 3_600_000, 8)
      expect(result.gCO2e).toBeUndefined()
    })

    test("ignores unknown energy unit", () => {
      const result = EnergyCapture.parseGreenPT({
        energy: { total: 1000, unit: "joules" },
      })
      expect(result.wh).toBeUndefined()
      expect(result.kwh).toBeUndefined()
      expect(result.joules).toBeUndefined()
    })

    test("ignores unknown emissions unit", () => {
      const result = EnergyCapture.parseGreenPT({
        emissions: { total: 1000, unit: "kgCO2" },
      })
      expect(result.gCO2e).toBeUndefined()
    })

    test("handles empty impact object", () => {
      const result = EnergyCapture.parseGreenPT({})
      expect(result.source).toBe("measured")
      expect(result.provider).toBe("greenpt")
      expect(result.wh).toBeUndefined()
      expect(result.gCO2e).toBeUndefined()
    })
  })

  describe("store and consume", () => {
    beforeEach(() => {
      // Clear any leftover state
      EnergyCapture.consume(undefined)
      EnergyCapture.consume("ses1")
      EnergyCapture.consume("ses2")
    })

    const energy = () => ({
      wh: 1,
      source: "measured" as const,
      provider: "test",
    })

    test("store then consume returns the energy", () => {
      EnergyCapture.store(undefined, energy())
      const result = EnergyCapture.consume(undefined)
      expect(result).toBeDefined()
      expect(result!.wh).toBe(1)
      expect(result!.provider).toBe("test")
    })

    test("consume deletes the entry", () => {
      EnergyCapture.store(undefined, energy())
      EnergyCapture.consume(undefined)
      const second = EnergyCapture.consume(undefined)
      expect(second).toBeUndefined()
    })

    test("consume with no prior store returns undefined", () => {
      const result = EnergyCapture.consume(undefined)
      expect(result).toBeUndefined()
    })

    test("session-keyed storage works", () => {
      EnergyCapture.store("ses1", { ...energy(), provider: "p1" })
      EnergyCapture.store("ses2", { ...energy(), provider: "p2" })
      const r1 = EnergyCapture.consume("ses1")
      const r2 = EnergyCapture.consume("ses2")
      expect(r1!.provider).toBe("p1")
      expect(r2!.provider).toBe("p2")
    })

    test("different sessions don't interfere", () => {
      EnergyCapture.store("ses1", energy())
      const result = EnergyCapture.consume("ses2")
      expect(result).toBeUndefined()
      // ses1 still available
      const r1 = EnergyCapture.consume("ses1")
      expect(r1).toBeDefined()
    })

    test("later store overwrites earlier for same key", () => {
      EnergyCapture.store(undefined, { ...energy(), wh: 1 })
      EnergyCapture.store(undefined, { ...energy(), wh: 2 })
      const result = EnergyCapture.consume(undefined)
      expect(result!.wh).toBe(2)
    })

    test("discard removes pending energy", () => {
      EnergyCapture.store(undefined, energy())
      EnergyCapture.discard(undefined)
      const result = EnergyCapture.consume(undefined)
      expect(result).toBeUndefined()
    })

    test("discard is a no-op when nothing is pending", () => {
      // Should not throw
      EnergyCapture.discard(undefined)
      EnergyCapture.discard("nonexistent")
    })

    test("discard only affects the targeted key", () => {
      EnergyCapture.store("ses1", { ...energy(), provider: "p1" })
      EnergyCapture.store("ses2", { ...energy(), provider: "p2" })
      EnergyCapture.discard("ses1")
      expect(EnergyCapture.consume("ses1")).toBeUndefined()
      expect(EnergyCapture.consume("ses2")!.provider).toBe("p2")
    })
  })

  describe("parseProviderMetadataEnergy", () => {
    test("parses valid neuralwatt energy from SDK metadata", () => {
      const raw = {
        wh: 0.175486,
        kwh: 0.000175486,
        joules: 631.75,
        source: "measured",
        provider: "neuralwatt",
        method: "prorated_token_pool_weighted_multi_gpu_8",
        raw: { energy_joules: 631.75, energy_kwh: 0.000175486 },
      }
      const result = EnergyCapture.parseProviderMetadataEnergy(raw)
      expect(result).toBeDefined()
      expect(result!.source).toBe("measured")
      expect(result!.provider).toBe("neuralwatt")
      expect(result!.joules).toBe(631.75)
      expect(result!.kwh).toBe(0.000175486)
      expect(result!.wh).toBeCloseTo(0.175486, 5)
      expect(result!.method).toBe("prorated_token_pool_weighted_multi_gpu_8")
    })

    test("parses valid greenpt energy from SDK metadata", () => {
      const raw = {
        wh: 40433 / 3_600_000,
        kwh: 40433 / 3_600_000_000,
        joules: 40.433,
        gCO2e: 1 / 1_000_000,
        source: "measured",
        provider: "greenpt",
        raw: { energy: { total: 40433, unit: "Wms" } },
      }
      const result = EnergyCapture.parseProviderMetadataEnergy(raw)
      expect(result).toBeDefined()
      expect(result!.provider).toBe("greenpt")
      expect(result!.joules).toBeCloseTo(40.433, 3)
      expect(result!.gCO2e).toBeDefined()
    })

    test("returns undefined for invalid source", () => {
      const result = EnergyCapture.parseProviderMetadataEnergy({
        source: "unknown",
        provider: "test",
      })
      expect(result).toBeUndefined()
    })

    test("returns undefined for missing source", () => {
      const result = EnergyCapture.parseProviderMetadataEnergy({
        wh: 1,
        provider: "test",
      })
      expect(result).toBeUndefined()
    })

    test("handles partial fields gracefully", () => {
      const result = EnergyCapture.parseProviderMetadataEnergy({
        source: "estimated",
        wh: 0.5,
      })
      expect(result).toBeDefined()
      expect(result!.source).toBe("estimated")
      expect(result!.wh).toBe(0.5)
      expect(result!.kwh).toBeUndefined()
      expect(result!.joules).toBeUndefined()
      expect(result!.provider).toBeUndefined()
    })

    test("ignores non-number energy values", () => {
      const result = EnergyCapture.parseProviderMetadataEnergy({
        source: "measured",
        wh: "not a number",
        kwh: null,
        joules: true,
      })
      expect(result).toBeDefined()
      expect(result!.wh).toBeUndefined()
      expect(result!.kwh).toBeUndefined()
      expect(result!.joules).toBeUndefined()
    })
  })

  describe("wrapResponse", () => {
    function makeSSEResponse(lines: string[]): Response {
      const body = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          controller.enqueue(encoder.encode(lines.join("\n") + "\n"))
          controller.close()
        },
      })
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })
    }

    beforeEach(() => {
      EnergyCapture.consume(undefined)
      EnergyCapture.consume("test-session")
    })

    test("captures neuralwatt energy from SSE comment", async () => {
      const response = makeSSEResponse([
        'data: {"choices":[{"delta":{"content":"Hello"}}]}',
        ': energy {"energy_joules":100,"energy_kwh":0.0000278}',
        "data: [DONE]",
      ])

      const wrapped = EnergyCapture.wrapResponse(response, "test-session")
      // Read the stream fully
      const reader = wrapped.body!.getReader()
      const chunks: Uint8Array[] = []
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
      }

      // Verify energy was captured
      const energy = EnergyCapture.consume("test-session")
      expect(energy).toBeDefined()
      expect(energy!.source).toBe("measured")
      expect(energy!.provider).toBe("neuralwatt")
      expect(energy!.joules).toBe(100)
    })

    test("passes bytes through unchanged", async () => {
      const original = 'data: {"test":"data"}\n: energy {"energy_joules":50}\ndata: [DONE]\n'
      const response = new Response(original, {
        headers: { "content-type": "text/event-stream" },
      })

      const wrapped = EnergyCapture.wrapResponse(response)
      const text = await new Response(wrapped.body).text()
      expect(text).toBe(original)
    })

    test("captures GreenPT impact from data line", async () => {
      const response = makeSSEResponse([
        'data: {"choices":[],"impact":{"energy":{"total":1000,"unit":"Wms"},"emissions":{"total":5,"unit":"ugCO2e"}}}',
        "data: [DONE]",
      ])

      const wrapped = EnergyCapture.wrapResponse(response)
      await new Response(wrapped.body).text()

      const energy = EnergyCapture.consume(undefined)
      expect(energy).toBeDefined()
      expect(energy!.provider).toBe("greenpt")
      expect(energy!.joules).toBeCloseTo(1, 3)
    })

    test("no energy captured from normal SSE stream", async () => {
      const response = makeSSEResponse([
        'data: {"choices":[{"delta":{"content":"Hi"}}]}',
        "data: [DONE]",
      ])

      const wrapped = EnergyCapture.wrapResponse(response)
      await new Response(wrapped.body).text()

      const energy = EnergyCapture.consume(undefined)
      expect(energy).toBeUndefined()
    })

    test("returns response unchanged when body is null", () => {
      const response = new Response(null, { status: 204 })
      const wrapped = EnergyCapture.wrapResponse(response)
      expect(wrapped).toBe(response)
    })

    test("preserves response headers and status", async () => {
      const response = makeSSEResponse([": energy {}", "data: [DONE]"])
      const wrapped = EnergyCapture.wrapResponse(response)
      expect(wrapped.status).toBe(200)
      expect(wrapped.headers.get("content-type")).toBe("text/event-stream")
    })
  })
})
