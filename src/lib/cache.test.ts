import { describe, expect, test } from "bun:test";
import { summarizeCache } from "./cache";
import type { Metrics } from "./protocol";

const price = { input: 0.1, cacheRead: 0.01 };
const metrics = (over: Partial<Metrics>): Metrics => ({
  calls: 3,
  inputTokens: 7699,
  outputTokens: 120,
  cacheReadTokens: 0,
  cacheHitRate: 0,
  costUsd: 0.0008,
  unpricedTurns: 0,
  ...over,
});

describe("summarizeCache", () => {
  test("a single call says nothing: it cannot have been served from a cache", () => {
    expect(summarizeCache(metrics({ calls: 1 }), price)).toBeNull();
  });

  test("nothing sent yet says nothing", () => {
    expect(summarizeCache(metrics({ cacheHitRate: null }), price)).toBeNull();
  });

  test("hits show the share, the exact counts and what they saved", () => {
    const s = summarizeCache(
      metrics({ cacheReadTokens: 3584, cacheHitRate: 3584 / 7699 }),
      price,
    );
    expect(s?.label).toBe("47%");
    expect(s?.title).toContain("3,584 of 7,699 input tokens");
    expect(s?.title).toContain("$0.01 instead of $0.10 per 1M");
    // 3,584 tokens x ($0.10 - $0.01) per 1M = $0.00032
    expect(s?.title).toContain("$0.0003 saved");
  });

  test("zero hits after several calls is shown as 0% and explained, not hidden", () => {
    const s = summarizeCache(metrics({}), price);
    expect(s?.label).toBe("0%");
    expect(s?.title).toContain("None of the 7,699 input tokens");
    expect(s?.title).toContain("blocks of 128 tokens");
    expect(s?.title).toContain("large contexts");
  });

  test("a tiny but real share is not rounded to a false 0%", () => {
    const s = summarizeCache(
      metrics({
        inputTokens: 100_000,
        cacheReadTokens: 128,
        cacheHitRate: 128 / 100_000,
      }),
      price,
    );
    expect(s?.label).toBe("<1%");
  });

  test("a model with no cache price bills cache reads at the input price: no saving is claimed", () => {
    const s = summarizeCache(
      metrics({ cacheReadTokens: 1000, cacheHitRate: 0.2 }),
      { input: 0.1 },
    );
    expect(s?.title).not.toContain("saved");
  });
});
