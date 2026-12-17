// The time each model turn and each tool call took, as the SDK records it (SDK 1.5.0 keeps a timing trace on every run mark and saves it with the session), tied to the messages
// of the history, so a chat that is opened again shows the same times it showed while it ran. SDK 1.6.0 adds the whole time of a task that took several runs (`timing.work`): a research
// that ran for 7 minutes is one piece of work whose first run took 2.5 seconds, and "worked for 7 min" is the figure for the answer that ends it.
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
  /**
   * How long the WHOLE of a task took, by the index of the assistant message that ended it (its last reply): from the first prompt to this answer, in wall-clock time, background work and
   * all. Only for a task that took several runs (the run that started a research, the wait, the wake run that wrote the report) and has ended; a single run has no entry, its turns say it.
   */
  work: Map<number, number>;
}

/** A task that has ended after several runs: its id (the SDK's id of its first run) and how long it took. */
export interface EndedWork {
  id: string;
  ms: number;
}

// The task a run belongs to, when that task has ended and took more than one run.
function endedWorkOf(
  timing: RunTimingTrace | undefined,
): EndedWork | undefined {
  const work = timing?.work;
  if (!work || work.durationMs === undefined || work.runs <= 1)
    return undefined;
  return { id: work.id, ms: work.durationMs };
}

/**
 * The task the newest run ended, if it took several runs: what to announce when a run ends live. The SDK carries the same `work` on every run of a task, so the newest run says it for all.
 * In: the run marks, out: the task, or undefined while it goes on (background workers still running) or when it was a single run.
 */
export function endedWork(
  marks: readonly RunMarkLike[],
): EndedWork | undefined {
  let newest: RunMarkLike | undefined;
  for (const mark of marks) if (!newest || mark.i >= newest.i) newest = mark;
  return endedWorkOf(newest?.timing);
}

/**
 * Ties the SDK's timing traces to the saved history. A run owns the messages from where its mark points to where the next run's mark points (its user message, then its turns, in order),
 * and its n-th assistant message is its n-th turn (the time of a turn runs from its model request to the end of its tools, which is what the reply's footer shows). A run with no trace (one saved by an older SDK, or one cut off before its first turn) simply has no times.
 */
export function messageTimes(
  messages: readonly Message[],
  marks: readonly RunMarkLike[],
): MessageTimes {
  const out: MessageTimes = {
    turns: new Map(),
    tools: new Map(),
    work: new Map(),
  };
  // The last reply of the newest run of each ended task: where its whole time is shown.
  const ends = new Map<string, { at: number; ms: number }>();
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
    const ended = endedWorkOf(timing);
    const last = replies[replies.length - 1];
    if (ended && last !== undefined)
      ends.set(ended.id, { at: last, ms: ended.ms });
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
  for (const { at, ms } of ends.values()) out.work.set(at, ms);
  return out;
}

/** The part of the SDK's background task record (`<session>/background/<id>.json`) that says how long a worker took. */
export interface TaskRecordLike {
  callId?: string;
  startedAt: number;
  finishedAt?: number;
}

/**
 * How long each background worker (a deep research, a sub agent) worked, by the id of the call that started it: from the moment it was sent to work to its answer. The call's own time
 * is a few milliseconds (it returns at once), so the row of a research said nothing about the minutes it took. A record that has not finished, or has no call id, gives no entry.
 */
export function workerTimes(
  records: readonly TaskRecordLike[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const record of records) {
    if (!record.callId || record.finishedAt === undefined) continue;
    out.set(record.callId, Math.max(0, record.finishedAt - record.startedAt));
  }
  return out;
}
