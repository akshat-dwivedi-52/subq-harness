// How often does the Main Agent get a scheduling call WRONG on its first try? It asks the real model for a few typical schedules through the real `scheduled_actions` tool and
// reports, for each, whether the first `create` was accepted and, when not, what the tool said. Run it after ANY change to the tool's description or to what the tool forgives:
//
//   bun --env-file=.env scripts/schedule-calls.ts
//
// It uses a temporary data folder (never .agent-accel) and costs a few cents at most.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ownHome = process.env.SUBQ_HOME === undefined;
process.env.SUBQ_HOME ??= mkdtempSync(join(tmpdir(), "subq-schedule-calls-"));
const { createChatAgent } = await import("../src/server/chat-agent");

const REQUESTS = [
  "Every day at 8:00 AM I want a one-line motivational quote. Please schedule that for me, starting tomorrow.",
  "Every Monday at 9am write me a short weekly planning checklist.",
  "Remind me to stretch: every 2 hours, starting at 3:00 PM today, a one-sentence stretch suggestion.",
  "Tomorrow at 7:30 PM, once, write a short bedtime story for a five year old.",
  "Each evening at 9pm give me three reflection questions for the day.",
  "Schedule a word-of-the-day for 6:45 AM every morning.",
];
const TRIES = 2;

interface Outcome {
  request: string;
  firstCreate: "accepted" | "rejected" | "none";
  problem?: string;
  creates: number;
  /** The fields the model put in `scheduled_action` on its first create. */
  sent?: string[];
  /** SubQ sent the reasoning of the first model call encrypted (an opaque token, not words). */
  encrypted?: boolean;
}

async function attempt(request: string): Promise<Outcome> {
  let firstThinking = "";
  const { agent } = createChatAgent(
    `calls-${Math.random().toString(36).slice(2, 10)}`,
  );
  try {
    // The app streams every reply; so does this, unless told otherwise (SCHEDULE_CALLS_RUN=1 uses the non-streaming `run`).
    if (process.env.SCHEDULE_CALLS_RUN === "1") await agent.run(request);
    else {
      const stream = agent.stream(request);
      for await (const event of stream) {
        if (
          event.type === "thinking_delta" &&
          event.thinkingDelta &&
          firstThinking.length < 40
        )
          firstThinking += event.thinkingDelta;
      }
      await stream.result();
    }
  } catch (err) {
    console.error("  run failed:", err instanceof Error ? err.message : err);
  }
  const calls = new Map<string, Record<string, unknown>>();
  const creates: { error: boolean; text: string; sent: string[] }[] = [];
  for (const message of agent.context.messages) {
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "tool_call" && part.name === "scheduled_actions")
        calls.set(part.id, part.arguments);
      if (
        part.type === "tool_result" &&
        part.name === "scheduled_actions" &&
        calls.get(part.id)?.command === "create"
      )
        creates.push({
          error: part.isError === true,
          text:
            typeof part.result === "string"
              ? part.result
              : JSON.stringify(part.result),
          sent: Object.keys(
            (calls.get(part.id)?.scheduled_action ?? {}) as Record<
              string,
              unknown
            >,
          ).sort(),
        });
    }
  }
  agent.close();
  const first = creates[0];
  return {
    request,
    encrypted: /^\s*rt\d+\.\d+\./.test(firstThinking),
    firstCreate: first ? (first.error ? "rejected" : "accepted") : "none",
    ...(first?.error
      ? {
          problem: (
            /\(1\) (.*?)(?: Valid example|$)/s.exec(first.text)?.[1] ??
            first.text
          )
            .replace(/\s+/g, " ")
            .slice(0, 160),
        }
      : {}),
    creates: creates.length,
    ...(first ? { sent: first.sent } : {}),
  };
}

// SubQ limits how many requests may run at once for a model, so the attempts go in small batches.
const jobs = REQUESTS.flatMap((r) => Array.from({ length: TRIES }, () => r));
const outcomes: Outcome[] = [];
for (let i = 0; i < jobs.length; i += 4)
  outcomes.push(
    ...(await Promise.all(
      jobs
        .slice(i, i + 4)
        .map((r) =>
          attempt(r).catch(
            (): Outcome => ({ request: r, firstCreate: "none", creates: 0 }),
          ),
        ),
    )),
  );
for (const o of outcomes)
  console.log(
    `${o.firstCreate.padEnd(8)} ${String(o.creates)} create(s)  ${JSON.stringify(o.request.slice(0, 46))}${o.sent ? `\n           sent: ${o.sent.join(", ")}` : ""}  reasoning: ${o.encrypted ? "ENCRYPTED" : "readable"}${o.problem ? `\n           -> ${o.problem}` : ""}`,
  );
const rejected = outcomes.filter((o) => o.firstCreate === "rejected").length;
const made = outcomes.filter((o) => o.firstCreate !== "none").length;
const enc = outcomes.filter((o) => o.encrypted);
console.log(
  `\nreasoning encrypted in ${enc.length} of ${outcomes.length} runs; first create rejected in ${enc.filter((o) => o.firstCreate === "rejected").length} of those, and in ${outcomes.filter((o) => !o.encrypted && o.firstCreate === "rejected").length} of the ${outcomes.length - enc.length} readable ones`,
);
console.log(
  `\nFirst create rejected: ${rejected} of ${made} (${made ? Math.round((100 * rejected) / made) : 0}%)${outcomes.length - made ? `; ${outcomes.length - made} never reached create` : ""}`,
);
// The folder made above is the script's own: remove it (one given through SUBQ_HOME is left alone).
if (ownHome && process.env.SUBQ_HOME)
  rmSync(process.env.SUBQ_HOME, { recursive: true, force: true });
process.exit(0);
