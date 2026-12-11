// What the usage strip says about SubQ's prompt cache. Pure, so it is tested without a browser.
import { perMillion, usd } from "./format";
import type { ModelPrice } from "./model";
import type { Metrics } from "./protocol";

export interface CacheSummary {
  /** The percentage shown next to "cache". */
  label: string;
  /** The tooltip: exact numbers, and what they mean. */
  title: string;
}

const tokens = (n: number): string => n.toLocaleString("en-US");

/**
 * The cache item of the strip, or null when there is nothing honest to say yet. The first call of a conversation has nothing to be served from, so one call can only ever read
 * 0%: showing that number next to "cache" looks like a failure and is not one. From the second call on, the share of input tokens SubQ served from its cache is shown with the
 * exact counts and what they saved (cached tokens are billed at the cache-read price instead of the input price).
 */
export function summarizeCache(
  metrics: Metrics,
  price: Pick<ModelPrice, "input" | "cacheRead">,
): CacheSummary | null {
  if (metrics.calls < 2 || metrics.cacheHitRate === null) return null;
  const cached = metrics.cacheReadTokens;
  const percent = Math.round(metrics.cacheHitRate * 100);
  const label = cached > 0 && percent === 0 ? "<1%" : `${percent}%`;

  if (cached === 0)
    return {
      label,
      title: `None of the ${tokens(metrics.inputTokens)} input tokens were served from SubQ's cache. It reuses the unchanged start of a conversation in blocks of 128 tokens, and it is far more reliable on large contexts (tens of thousands of tokens) than on short chats, which often read 0%.`,
    };

  const readPrice = price.cacheRead ?? price.input;
  const saved = (cached * (price.input - readPrice)) / 1_000_000;
  return {
    label,
    title: `${tokens(cached)} of ${tokens(metrics.inputTokens)} input tokens were served from SubQ's cache, billed at ${perMillion(readPrice)} instead of ${perMillion(price.input)} per 1M tokens${saved > 0 ? `: about ${usd(saved)} saved` : ""}.`,
  };
}
