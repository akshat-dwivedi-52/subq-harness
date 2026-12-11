"use client";

import "@/styles/usage-strip.css";
import { summarizeCache } from "@/lib/cache";
import { compact, usd } from "@/lib/format";
import { SUBQ_PRICE } from "@/lib/model";
import { useChat } from "../chat/ChatProvider";

/**
 * The conversation's spending in one quiet line under the prompt box: context meter, calls, tokens, cache hit rate and exact cost.
 * It updates when a reply comes back (and after each model call of a long run), from the SDK's own totals, priced with model-prices.json.
 */
const UsageStrip = () => {
  const { state } = useChat();
  const { metrics, context, busy, online, ready } = state;

  // Nothing to say before the first snapshot: an empty line of the same height keeps the page from jumping.
  if (!ready) return <output className="usage-strip" aria-hidden="true" />;

  if (!online)
    return (
      <output className="usage-strip offline">
        Connection lost · reconnecting…
      </output>
    );

  const { used, window } = context;
  const pct =
    window && used !== null ? Math.min(100, (used / window) * 100) : null;
  const level =
    pct === null ? "" : pct >= 90 ? " hot" : pct >= 80 ? " warm" : "";
  // Shown only once a hit was possible (from the second call on), with a tooltip of exact counts and savings.
  const cache = metrics ? summarizeCache(metrics, SUBQ_PRICE) : null;
  const cost = metrics
    ? `${metrics.unpricedTurns > 0 && metrics.costUsd !== null ? "≥ " : ""}${usd(metrics.costUsd)}`
    : null;

  const label = [
    window
      ? `Context ${used === null ? "not measured yet" : `${used.toLocaleString()} tokens`} of ${window.toLocaleString()}`
      : "",
    metrics
      ? `${metrics.calls} model ${metrics.calls === 1 ? "call" : "calls"}, ${metrics.inputTokens.toLocaleString()} tokens in, ${metrics.outputTokens.toLocaleString()} out${cache ? `, cache hit rate ${cache.label}` : ""}, cost ${cost}`
      : "No usage yet",
  ]
    .filter(Boolean)
    .join(". ");

  return (
    <output
      className={`usage-strip${busy ? " busy" : ""}`}
      aria-label={label}
      title={
        metrics?.unpricedTurns
          ? "Some calls have no known price, so the cost is a lower bound."
          : "Spending of this conversation, from SubQ's reported usage and the prices in model-prices.json."
      }
    >
      {window ? (
        <span className={`usage-item context${level}`}>
          <span className="meter" aria-hidden="true">
            <span style={{ width: `${pct ?? 0}%` }} />
          </span>
          <span>
            {used === null ? (
              `${compact(window)} context`
            ) : (
              <>
                <span className="value" key={used}>
                  {compact(used)}
                </span>
                {` / ${compact(window)} · ${pct !== null && pct < 1 && used > 0 ? "<1" : Math.round(pct ?? 0)}%`}
              </>
            )}
          </span>
        </span>
      ) : null}
      {metrics ? (
        <>
          <span className="usage-item">
            <span className="value" key={metrics.calls}>
              {metrics.calls}
            </span>
            {metrics.calls === 1 ? "call" : "calls"}
          </span>
          <span className="usage-item">
            <span
              className="value"
              key={`${metrics.inputTokens}/${metrics.outputTokens}`}
            >
              ↑ {compact(metrics.inputTokens)} · ↓{" "}
              {compact(metrics.outputTokens)}
            </span>
          </span>
          {cache && (
            <span className="usage-item" title={cache.title}>
              cache{" "}
              <span className="value" key={cache.label}>
                {cache.label}
              </span>
            </span>
          )}
          <span className="usage-item cost">
            <span className="value" key={cost}>
              {cost}
            </span>
          </span>
        </>
      ) : (
        <span className="usage-item">No usage yet</span>
      )}
    </output>
  );
};

export default UsageStrip;
