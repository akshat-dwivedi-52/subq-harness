// Guards the numbers the usage strip shows. Runs the real SDK pricing path with the real model-prices.json and scripted token counts (no network, no key, no cost).
import { describe, expect, test } from "bun:test";
import { Agent, fauxProvider } from "agent-accelerator";
import { parseModelPrices, SUBQ_MODEL, SUBQ_PRICE } from "@/lib/model";
import rawPrices from "../../model-prices.json";
import { ensureSubq } from "./subq";

// One scripted reply with exactly these token counts, priced by the SDK as the app prices a real SubQ reply.
async function costOf(usage: {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}) {
  ensureSubq();
  const faux = fauxProvider([{ text: "ok", usage }]);
  // Keep the scripted transport, but use the real model id so the SDK prices it from the registered SubQ entry.
  const agent = new Agent({ ...faux.config, model: SUBQ_MODEL });
  try {
    const res = await agent.run("hi");
    return {
      cost: res.usage.cost,
      report: agent.usageReport().total.cost.totalUsd,
    };
  } finally {
    agent.close();
  }
}

describe("prices are dollars per 1 MILLION tokens, whatever the context window is", () => {
  test("the shipped entry is the one the task specified", () => {
    expect(SUBQ_PRICE).toEqual({
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0,
      contextWindow: 4_000_000,
    });
  });

  test("1M input (500k from cache) + 1M output = $0.555", async () => {
    const { cost, report } = await costOf({
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cachedTokens: 500_000,
    });
    expect(cost?.inputCost).toBeCloseTo(0.05, 9); // 500k fresh x $0.10/M
    expect(cost?.cacheReadCost).toBeCloseTo(0.005, 9); // 500k cached x $0.01/M
    expect(cost?.outputCost).toBeCloseTo(0.5, 9); // 1M x $0.50/M
    expect(cost?.cacheWriteCost).toBe(0);
    expect(cost?.totalCost).toBeCloseTo(0.555, 9);
    expect(report).toBeCloseTo(0.555, 9); // usageReport() (what the strip shows) agrees with the run
  });

  test("4M input tokens cost $0.40, not $0.10 (the 4M window is not a price unit)", async () => {
    const { cost } = await costOf({
      inputTokens: 4_000_000,
      outputTokens: 0,
      cachedTokens: 0,
    });
    expect(cost?.totalCost).toBeCloseTo(0.4, 9);
  });

  test("a small reply scales linearly", async () => {
    const { cost } = await costOf({
      inputTokens: 10_000,
      outputTokens: 2_000,
      cachedTokens: 8_000,
    });
    expect(cost?.totalCost).toBeCloseTo(
      2_000 * 0.1e-6 + 8_000 * 0.01e-6 + 2_000 * 0.5e-6,
      9,
    );
  });
});

describe("model-prices.json validation", () => {
  test("the shipped file is valid", () => {
    expect(Object.keys(parseModelPrices(rawPrices))).toContain(SUBQ_MODEL);
  });

  test("a misspelled field is an error, never a silently missing price", () => {
    expect(() =>
      parseModelPrices({ "a/b": { input: 1, output: 1, cachRead: 0.1 } }),
    ).toThrow(/unknown field "cachRead"/);
  });

  test("bad values name the entry and field", () => {
    expect(() => parseModelPrices({ "a/b": { input: -1, output: 1 } })).toThrow(
      /"a\/b": input must be a number/,
    );
    expect(() => parseModelPrices({ "a/b": { input: 1 } })).toThrow(
      /input and output are required/,
    );
    expect(() =>
      parseModelPrices({ "a/b": { input: 1, output: 1, contextWindow: 1.5 } }),
    ).toThrow(/contextWindow must be a whole number/);
    expect(() =>
      parseModelPrices({ nomodel: { input: 1, output: 1 } }),
    ).toThrow(/provider\/model/);
  });
});
