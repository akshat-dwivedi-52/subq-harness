import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Message, RunTimingTrace } from "agent-accelerator";
import { Agent, fauxProvider, tool } from "agent-accelerator";
import { z } from "zod";
import { historyToChat } from "./history";
import { messageTimes } from "./timings";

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
