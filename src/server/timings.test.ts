import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Message, RunTimingTrace } from "agent-accelerator";
import { Agent, fauxProvider, tool } from "agent-accelerator";
import { z } from "zod";
import { historyToChat } from "./history";
import { endedWork, messageTimes, workerTimes } from "./timings";

const turn = (
  n: number,
  durationMs: number,
  extra: Partial<RunTimingTrace["turns"][number]> = {},
): RunTimingTrace["turns"][number] => ({
  turn: n,
  startedAt: 0,
  endedAt: durationMs,
  durationMs,
  tools: [],
  subagents: [],
  ...extra,
});
const run = (
  durationMs: number,
  turns: RunTimingTrace["turns"],
): RunTimingTrace => ({
  startedAt: 0,
  endedAt: durationMs,
  durationMs,
  totalLlmMs: 0,
  totalConcurrencyWaitMs: 0,
  totalFirstByteMs: 0,
  totalThinkingMs: 0,
  totalOutputMs: 0,
  totalToolsMs: 0,
  totalSubagentsMs: 0,
  totalHookMs: 0,
  totalPersistMs: 0,
  turns,
});

describe("messageTimes", () => {
  // run 1: user, a turn that calls a tool, its result, the answering turn. run 2: user, one turn.
  const messages: Message[] = [
    { role: "user", content: "one" },
    {
      role: "assistant",
      content: [{ type: "tool_call", id: "c1", name: "t", arguments: {} }],
    },
    {
      role: "tool",
      content: [{ type: "tool_result", id: "c1", result: "ok" }],
    } as unknown as Message,
    { role: "assistant", content: [{ type: "text", text: "answer" }] },
    { role: "user", content: "two" },
    { role: "assistant", content: [{ type: "text", text: "second" }] },
  ];
  const marks = [
    {
      i: 0,
      end: "done",
      timing: run(5000, [
        turn(1, 2000, {
          thinkingMs: 1500,
          tools: [
            {
              id: "c1",
              name: "t",
              startedAt: 0,
              endedAt: 40,
              durationMs: 40,
              attempts: [],
              status: "succeeded",
            },
          ],
        }),
        turn(2, 2900),
      ]),
    },
    { i: 4, end: "done", timing: run(800, [turn(1, 700)]) },
  ];

  test("each turn's time goes to its assistant message and each tool call's to its id", () => {
    const times = messageTimes(messages, marks);
    expect(times.turns.get(1)).toEqual({ durationMs: 2000, thinkingMs: 1500 });
    expect(times.turns.get(3)).toEqual({ durationMs: 2900 });
    expect(times.turns.get(5)).toEqual({ durationMs: 700 });
    expect(times.tools.get("c1")).toBe(40);
  });

  test("a run with no trace has no times, and odd marks are ignored", () => {
    const times = messageTimes(messages, [
      { i: 0, timing: marks[0]?.timing },
      { i: 4 },
      { i: 99, end: "done", timing: run(1, [turn(1, 1)]) },
      { i: -1, end: "done", timing: run(1, [turn(1, 1)]) },
    ]);
    expect(times.turns.get(1)?.durationMs).toBe(2000);
    expect(times.turns.has(5)).toBe(false);
  });

  test("history shows them: Thought-for and the footer time on each turn, and the call's own time", () => {
    const chat = historyToChat(messages, {
      times: messageTimes(messages, marks),
    });
    const replies = chat.filter((m) => m.role === "assistant");
    expect(replies[0]).toMatchObject({ thinkingMs: 1500 });
    expect(
      replies[0]?.role === "assistant" && replies[0].tools?.[0],
    ).toMatchObject({
      id: "c1",
      durationMs: 40,
    });
    expect(replies[0]).toMatchObject({ durationMs: 2000 });
    expect(replies[1]).toMatchObject({ durationMs: 2900 });
    expect(replies[2]).toMatchObject({ durationMs: 700 });
  });
});

describe("the whole time of a task (SDK 1.6.0 `timing.work`)", () => {
  // A research: run 1 starts it (user, a turn that launches it: 2.5 s), run 2 is the wake run that writes the report (no user message, one turn).
  const messages: Message[] = [
    { role: "user", content: "research this" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Research is running in the background." },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Here is the report." }],
    },
    { role: "user", content: "and something else" },
    { role: "assistant", content: [{ type: "text", text: "Done." }] },
  ];
  const work = (
    id: string,
    runs: number,
    durationMs?: number,
  ): NonNullable<RunTimingTrace["work"]> => ({
    id,
    startedAt: 0,
    activeMs: 3000,
    runs,
    ...(durationMs === undefined ? {} : { endedAt: durationMs, durationMs }),
  });
  // the later message "and something else" is its own run (so run 2 owns only the report)
  const later = { i: 3, timing: run(4000, [turn(1, 4000)]) };
  const withWork = (
    ms: number,
    turns: RunTimingTrace["turns"],
    w?: RunTimingTrace["work"],
  ): RunTimingTrace => ({ ...run(ms, turns), ...(w ? { work: w } : {}) });

  test("the answer that ends a task of several runs carries how long the whole task took, and the earlier replies keep their own times", () => {
    const task = work("r1", 2, 412_000); // 6 min 52 s, though the first run took 2.5 s
    const times = messageTimes(messages, [
      { i: 0, timing: withWork(2500, [turn(1, 2500)], task) },
      { i: 2, timing: withWork(41_000, [turn(1, 41_000)], task) },
      later,
    ]);
    expect(times.turns.get(1)?.durationMs).toBe(2500);
    expect(times.work.get(2)).toBe(412_000);
    expect(times.work.size).toBe(1);
  });

  test("a task still going (its work has no end yet) and a task of one run have no figure: the turn's own time says it", () => {
    const times = messageTimes(messages, [
      { i: 0, timing: withWork(2500, [turn(1, 2500)], work("r1", 1, 2500)) },
      { i: 2, timing: withWork(41_000, [turn(1, 41_000)], work("r2", 2)) },
      later,
    ]);
    expect(times.work.size).toBe(0);
  });

  test("two tasks are told apart by their ids: each ends at its own last reply", () => {
    const first = work("r1", 2, 412_000);
    const second = work("r4", 2, 9_000);
    const times = messageTimes(messages, [
      { i: 0, timing: withWork(2500, [turn(1, 2500)], first) },
      { i: 2, timing: withWork(41_000, [turn(1, 41_000)], first) },
      { i: 3, timing: withWork(4000, [turn(1, 4000)], second) },
    ]);
    expect(times.work.get(2)).toBe(412_000);
    expect(times.work.get(4)).toBe(9_000);
  });

  test("a run saved by an older SDK (no work) has none", () => {
    const times = messageTimes(messages, [
      { i: 0, timing: run(2500, [turn(1, 2500)]) },
      later,
    ]);
    expect(times.work.size).toBe(0);
  });

  test("history shows it on the reply that ends the task, as workMs next to that reply's own time", () => {
    const task = work("r1", 2, 412_000);
    const times = messageTimes(messages, [
      { i: 0, timing: withWork(2500, [turn(1, 2500)], task) },
      { i: 2, timing: withWork(41_000, [turn(1, 41_000)], task) },
      later,
    ]);
    const chat = historyToChat(messages, { times });
    const replies = chat.filter((m) => m.role === "assistant");
    expect(replies[0]).toMatchObject({ durationMs: 2500 });
    expect(replies[0] && "workMs" in replies[0]).toBe(false);
    expect(replies[1]).toMatchObject({ durationMs: 41_000, workMs: 412_000 });
    expect(replies[2] && "workMs" in replies[2]).toBe(false);
  });

  test("endedWork: what the newest run ended, for announcing it live (nothing while the task goes on, or after a single run)", () => {
    const task = work("r1", 2, 412_000);
    const marks = [
      { i: 0, timing: withWork(2500, [turn(1, 2500)], task) },
      { i: 2, timing: withWork(41_000, [turn(1, 41_000)], task) },
    ];
    expect(endedWork(marks)).toEqual({ id: "r1", ms: 412_000 });
    expect(endedWork([{ i: 0, timing: withWork(1, [], work("r1", 2)) }])).toBe(
      undefined,
    );
    expect(
      endedWork([{ i: 0, timing: withWork(1, [], work("r1", 1, 5)) }]),
    ).toBe(undefined);
    expect(endedWork([])).toBe(undefined);
  });
});

describe("times that the SDK saved", () => {
  let home = "";
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-times-"));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  test("a conversation opened again from disk still has every turn's and call's time", async () => {
    const dir = path.join(home, "sessions");
    const pause = tool({
      name: "pause",
      description: "waits a moment",
      input: z.object({}),
      execute: async () => {
        await Bun.sleep(60);
        return "done";
      },
    });
    const make = () => {
      const faux = fauxProvider(
        [
          {
            thinking: "Let me wait first.",
            toolCalls: [{ name: "pause", arguments: {} }],
          },
          "All done.",
        ],
        { repeatLast: true } as never,
      );
      return new Agent({
        ...faux.config,
        home,
        persist: { dir },
        sessionId: "times-chat",
        tools: { pause },
      });
    };
    const first = make();
    await first.run("go");
    first.close();
    // a new Agent over the same folder: what a chat opened after the server was restarted has
    const again = make();
    const messages = again.context.messages;
    const times = messageTimes(messages, again.runMarks);
    const chat = historyToChat(messages, { times });
    again.close();
    const replies = chat.filter((m) => m.role === "assistant");
    const call = replies[0]?.role === "assistant" && replies[0].tools?.[0];
    expect(call && call.durationMs).toBeGreaterThanOrEqual(50);
    // the turn that ran the tool took at least as long as the tool, and the answering turn has its own time
    expect(
      replies[0]?.role === "assistant" && replies[0].durationMs,
    ).toBeGreaterThanOrEqual(50);
    const last = replies.at(-1);
    expect(last?.role === "assistant" && last.durationMs).toBeGreaterThan(0);
    expect(times.turns.size).toBe(2);
  });
});

describe("the time a background worker took (a research, a sub agent)", () => {
  test("is the SDK's record of when it was sent to work and when it answered, by the call that started it", () => {
    const times = workerTimes([
      { callId: "c1", startedAt: 1000, finishedAt: 1000 + 631_000 },
      { callId: "c2", startedAt: 5000, finishedAt: 7500 },
    ]);
    expect(times.get("c1")).toBe(631_000);
    expect(times.get("c2")).toBe(2500);
  });

  test("a worker still going, or with no call id, has no time; a clock that went back never gives a negative one", () => {
    const times = workerTimes([
      { callId: "running", startedAt: 1000 },
      { startedAt: 1000, finishedAt: 9000 },
      { callId: "back", startedAt: 9000, finishedAt: 1000 },
    ]);
    expect(times.has("running")).toBe(false);
    expect(times.size).toBe(1);
    expect(times.get("back")).toBe(0);
  });

  test("history gives the call that time instead of its own launch time, and none when there is no record", () => {
    const messages: Message[] = [
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: [
          {
            type: "tool_call",
            id: "call-1",
            name: "deep-research",
            arguments: { task: "x" },
          },
        ],
      } as Message,
      {
        role: "tool",
        content: [
          {
            type: "tool_result",
            id: "call-1",
            result:
              "[worker research-agent-ab12cd34] started in background (task x)",
          },
        ],
      } as Message,
      {
        role: "user",
        content: "[worker research-agent-ab12cd34] replied: the report",
      },
    ];
    const times = {
      turns: new Map(),
      tools: new Map([["call-1", 2]]),
      work: new Map(),
    };
    const call = (
      out: ReturnType<typeof historyToChat>,
    ): { durationMs?: number; status: string } | undefined =>
      out.flatMap((m) => (m.role === "assistant" ? (m.tools ?? []) : []))[0];
    const withTime = call(
      historyToChat(messages, { times, workerTime: () => 631_000 }),
    );
    expect(withTime?.status).toBe("done");
    expect(withTime?.durationMs).toBe(631_000);
    const without = call(
      historyToChat(messages, { times, workerTime: () => undefined }),
    );
    expect(without?.status).toBe("done");
    expect(without?.durationMs).toBeUndefined();
  });
});
