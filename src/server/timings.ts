// The time each model turn and each tool call took, as the SDK records it (SDK 1.5.0 keeps a timing trace on every run mark and saves it with the session), tied to the messages
// of the history, so a chat that is opened again shows the same times it showed while it ran.
import type { Message, RunTimingTrace } from "agent-accelerator";

/** The part of the SDK's run mark this needs: where the run starts in the history, how it ended, and its timing trace. */
export interface RunMarkLike {
  i: number;
  end?: string;
  timing?: RunTimingTrace;
}

/** What one model turn took. `thinkingMs` is the time it spent producing reasoning, when it did. */
export interface TurnTimes {
  durationMs: number;
  thinkingMs?: number;
}

export interface MessageTimes {
  /** By the index of the turn's assistant message in the history. */
  turns: Map<number, TurnTimes>;
  /** Each tool call's time, by the call's id. */
  tools: Map<string, number>;
}

/**
 * Ties the SDK's timing traces to the saved history. A run owns the messages from where its mark points to where the next run's mark points (its user message, then its turns, in order),
 * and its n-th assistant message is its n-th turn (the time of a turn runs from its model request to the end of its tools, which is what the reply's footer shows). A run with no trace (one saved by an older SDK, or one cut off before its first turn) simply has no times.
 */
export function messageTimes(
  messages: readonly Message[],
  marks: readonly RunMarkLike[],
): MessageTimes {
  const out: MessageTimes = { turns: new Map(), tools: new Map() };
  const sorted = marks
    .filter((m) => Number.isInteger(m.i) && m.i >= 0 && m.i < messages.length)
    .sort((a, b) => a.i - b.i);
  sorted.forEach((mark, k) => {
    const timing = mark.timing;
    if (!timing) return;
    const to = sorted[k + 1]?.i ?? messages.length;
    const replies: number[] = [];
    for (let at = mark.i; at < to; at++)
      if (messages[at]?.role === "assistant") replies.push(at);
    const turns = [...timing.turns].sort((a, b) => a.turn - b.turn);
    turns.forEach((turn, n) => {
      for (const call of turn.tools) out.tools.set(call.id, call.durationMs);
      const at = replies[n];
      if (at === undefined) return;
      out.turns.set(at, {
        durationMs: turn.durationMs,
        ...(turn.thinkingMs ? { thinkingMs: turn.thinkingMs } : {}),
      });
    });
  });
  return out;
}
