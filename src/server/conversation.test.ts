import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Agent, fauxProvider, setConfigs, tool } from "agent-accelerator";
import { z } from "zod";
import type {
  ResearchActivity,
  ResearchLive,
  ServerEvent,
} from "@/lib/protocol";
import { RESEARCH_TOOL } from "@/lib/research";
import { Conversation } from "./conversation";
import { createResearch } from "./research";
import { createResearchLog } from "./research-log";

// The SDK downloads its model catalog on first use; these tests must not need the network.
beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

// What SubQ sent for the reply that showed as gibberish: the reasoning as one opaque token (rt1.0. + base64, ending in padding).
const OPAQUE = `rt1.0.${"qKNhISv2dKXgLANBDma8kqbM0nbkacrRZsBdst6w+/".repeat(40)}=`;

// Runs one scripted reply through the real conversation hub and returns every event it pushed, plus the conversation (for its snapshot).
async function reply(thinking: string, text: string) {
  const faux = fauxProvider([{ text, thinking }]);
  // Never the real chat list: this conversation records itself nowhere.
  const conversation = new Conversation(
    "test-1",
    new Agent({ ...faux.config }),
    { recordMessage() {}, touch() {} },
  );
  const events: ServerEvent[] = [];
  conversation.subscribe((event) => events.push(event));
  conversation.send({ text: "hello", prompt: "hello", attachments: [] });
  const deadline = Date.now() + 5000;
  while (!events.some((e) => e.t === "assistant_end")) {
    if (Date.now() > deadline) throw new Error("the reply never ended");
    await Bun.sleep(5);
  }
  return { events, conversation };
}

const joined = (events: ServerEvent[], t: "text" | "thinking") =>
  events.flatMap((e) => (e.t === t ? [e.delta] : [])).join("");

describe("a reply whose reasoning SubQ encrypted", () => {
  test("the token is never pushed as thinking: the reply is marked instead, and the answer is untouched", async () => {
    const { events } = await reply(
      OPAQUE,
      "Dense attention compares every pair of tokens.",
    );
    expect(events.filter((e) => e.t === "thinking")).toHaveLength(0);
    expect(events.filter((e) => e.t === "thinking_hidden")).toHaveLength(1);
    expect(joined(events, "text")).toBe(
      "Dense attention compares every pair of tokens.",
    );
    expect(events.find((e) => e.t === "assistant_end")).toMatchObject({
      status: "done",
    });
  });

  test("after a reload the saved conversation shows the same: no gibberish, a hidden mark, the answer", async () => {
    const { conversation } = await reply(OPAQUE, "The answer.");
    const snapshot = conversation.snapshot();
    const answer = snapshot.messages.find((m) => m.role === "assistant");
    expect(answer).toMatchObject({
      role: "assistant",
      text: "The answer.",
      thinking: "",
      thinkingHidden: true,
    });
  });
});

describe("a reply with readable reasoning", () => {
  test("is pushed as thinking, word for word, with no hidden mark", async () => {
    const reasoning =
      "We need to explain the difference between dense and sub-quadratic attention.";
    const { events, conversation } = await reply(reasoning, "Short answer.");
    expect(joined(events, "thinking")).toBe(reasoning);
    expect(events.some((e) => e.t === "thinking_hidden")).toBe(false);
    const answer = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant");
    expect(answer).toMatchObject({ thinking: reasoning });
    expect(answer && "thinkingHidden" in answer).toBe(false);
  });

  test("reasoning that merely starts with an r is not mistaken for a token", async () => {
    const { events } = await reply("right, so the idea is simple", "ok");
    expect(joined(events, "thinking")).toBe("right, so the idea is simple");
    expect(events.some((e) => e.t === "thinking_hidden")).toBe(false);
  });
});

describe("a reply that uses a tool", () => {
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  };

  // A scripted model that calls `slow_tool` and then answers; the tool waits for the test to let it finish, so the test can look in the middle.
  function withTool(wait?: Promise<void>) {
    const faux = fauxProvider([
      {
        text: "Let me check.",
        toolCalls: [{ name: "slow_tool", arguments: { q: "x" } }],
      },
      { text: "All done." },
    ]);
    const slow = tool({
      name: "slow_tool",
      description: "Waits, then answers.",
      input: z.object({ q: z.string() }),
      execute: async () => {
        await wait;
        return { answer: 42 };
      },
    });
    const conversation = new Conversation(
      "test-tool",
      new Agent({ ...faux.config, tools: { slow_tool: slow } }),
      { recordMessage() {}, touch() {} },
    );
    const events: ServerEvent[] = [];
    conversation.subscribe((e) => events.push(e));
    return { conversation, events };
  }

  const ended = (events: ServerEvent[], n: number) =>
    events.filter((e) => e.t === "assistant_end").length >= n;
  async function until(events: ServerEvent[], done: () => boolean) {
    const deadline = Date.now() + 5000;
    while (!done()) {
      if (Date.now() > deadline)
        throw new Error(
          `timed out; events: ${events.map((e) => e.t).join(",")}`,
        );
      await Bun.sleep(5);
    }
  }

  test("pushes the call and its result, ends the turn, and the answer after the tool is a new reply", async () => {
    const { conversation, events } = withTool();
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await until(events, () => ended(events, 2));

    const order = events
      .map((e) => e.t)
      .filter((t) =>
        ["assistant_start", "tool_start", "tool_end", "assistant_end"].includes(
          t,
        ),
      );
    expect(order).toEqual([
      "assistant_start",
      "tool_start",
      "tool_end",
      "assistant_end",
      "assistant_start",
      "assistant_end",
    ]);

    const start = events.find((e) => e.t === "tool_start");
    expect(start).toMatchObject({
      calls: [{ name: "slow_tool", args: { q: "x" } }],
    });
    const end = events.find((e) => e.t === "tool_end");
    expect(end).toMatchObject({
      results: [{ result: JSON.stringify({ answer: 42 }, null, 2) }],
    });
    // the two turns are different replies
    const starts = events
      .filter((e) => e.t === "assistant_start")
      .map((e) => (e.t === "assistant_start" ? e.id : ""));
    expect(new Set(starts).size).toBe(2);
    expect(joined(events, "text")).toBe("Let me check.All done.");
  });

  test("after the run, a reload shows the same: the turn with its tool and result, then the answer", async () => {
    const { conversation, events } = withTool();
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await until(events, () => ended(events, 2));
    await Bun.sleep(20);
    const chat = conversation.snapshot().messages;
    expect(chat.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    const [, first, second] = chat;
    expect(first?.role === "assistant" && first.tools?.[0]).toMatchObject({
      name: "slow_tool",
      status: "done",
      result: JSON.stringify({ answer: 42 }, null, 2),
    });
    expect(first).toMatchObject({ text: "Let me check." });
    expect(second).toMatchObject({ text: "All done." });
  });

  test("a browser that joins while the tool runs sees that turn once, with the tool running (not twice)", async () => {
    const hold = gate();
    const { conversation, events } = withTool(hold.opened);
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await until(events, () => events.some((e) => e.t === "tool_start"));
    await Bun.sleep(30);
    const chat = conversation.snapshot().messages;
    const replies = chat.filter((m) => m.role === "assistant");
    expect(replies).toHaveLength(1);
    expect(
      replies[0]?.role === "assistant" &&
        replies[0].tools?.map((t) => t.status),
    ).toEqual(["running"]);
    expect(replies[0]).toMatchObject({
      status: "streaming",
      text: "Let me check.",
    });

    hold.open();
    await until(events, () => ended(events, 2));
  });

  test("a tool that throws is shown as an error and the model still answers", async () => {
    const faux = fauxProvider([
      { toolCalls: [{ name: "broken", arguments: {} }] },
      { text: "That failed." },
    ]);
    const broken = tool({
      name: "broken",
      description: "Always fails.",
      input: z.object({}),
      execute: () => {
        throw new Error("nope");
      },
    });
    const conversation = new Conversation(
      "test-broken",
      new Agent({ ...faux.config, tools: { broken } }),
      { recordMessage() {}, touch() {} },
    );
    const events: ServerEvent[] = [];
    conversation.subscribe((e) => events.push(e));
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await until(events, () => ended(events, 2));
    const end = events.find((e) => e.t === "tool_end");
    expect(end).toMatchObject({ results: [{ isError: true }] });
    expect(joined(events, "text")).toBe("That failed.");
  });
});

describe("a run that fails after a tool finished", () => {
  test("a reload says the reply is missing and offers Retry, instead of ending quietly at the tool", async () => {
    const faux = fauxProvider([
      { toolCalls: [{ name: "echo", arguments: {} }] },
      { error: { status: 400, message: "bad request" } },
    ]);
    const echo = tool({
      name: "echo",
      description: "Echoes.",
      input: z.object({}),
      execute: () => "echoed",
    });
    const conversation = new Conversation(
      "test-fail-after-tool",
      new Agent({ ...faux.config, tools: { echo } }),
      { recordMessage() {}, touch() {} },
    );
    const events: ServerEvent[] = [];
    conversation.subscribe((e) => events.push(e));
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    const deadline = Date.now() + 5000;
    while (
      !events.some((e) => e.t === "assistant_end" && e.status === "error")
    ) {
      if (Date.now() > deadline) throw new Error("the run never failed");
      await Bun.sleep(5);
    }
    await Bun.sleep(30);
    const chat = conversation.snapshot().messages;
    expect(chat.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(chat[1]?.role === "assistant" && chat[1].tools?.[0]).toMatchObject({
      name: "echo",
      status: "done",
      result: "echoed",
    });
    expect(chat[2]).toMatchObject({ id: "unanswered", status: "error" });
  });
});

describe("a chat that can do deep research", () => {
  // Main (marker ROLE:MAIN) calls the research tool; the lead (ROLE:LEAD) starts one helper; the helper searches. The search waits for the test, so the test can look in the middle.
  const logHomes: string[] = [];
  afterEach(() => {
    for (const home of logHomes.splice(0))
      fs.rmSync(home, { recursive: true, force: true });
  });
  function researchChat(wait?: Promise<void>) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-conv-research-"));
    logHomes.push(home);
    const log = createResearchLog(home);
    const seenByMain: string[] = [];
    const faux = fauxProvider(
      [
        (req) => {
          const sys = String(req.body.messages?.[0]?.content ?? "");
          const hasResult = req.body.messages.some(
            (m: { role: string }) => m.role === "tool",
          );
          if (sys.includes("ROLE:MAIN")) {
            seenByMain.push(req.lastUserText);
            return hasResult
              ? "Here is what it found."
              : {
                  toolCalls: [
                    { name: RESEARCH_TOOL, arguments: { task: "the brief" } },
                  ],
                };
          }
          if (sys.includes("ROLE:LEAD"))
            return hasResult
              ? "## Summary\nDone."
              : {
                  toolCalls: [
                    {
                      name: "subagents",
                      arguments: {
                        command: "spawn",
                        name: "angle",
                        task: "the one angle",
                        instructions: "ROLE:WORKER",
                        tools: ["web_search"],
                      },
                    },
                  ],
                };
          return hasResult
            ? "found"
            : {
                text: "Looking at the prices first. ",
                toolCalls: [
                  { name: "web_search", arguments: { query: "the query" } },
                ],
              };
        },
      ],
      { repeatLast: true } as never,
    );
    const sink: {
      push: (a: ResearchActivity) => void;
      live: (key: string, live: ResearchLive) => void;
    } = { push: () => {}, live: () => {} };
    const web_search = tool({
      name: "web_search",
      description: "s",
      input: z.object({ query: z.string() }),
      execute: async () => {
        await wait;
        return { results: [{ url: "https://x.test" }] };
      },
    });
    const research = createResearch({
      onActivity: (a) => sink.push(a),
      onLive: (key, live) => sink.live(key, live),
      tools: { web_search },
      model: faux.config.model,
      agent: { ...faux.config, instructions: "ROLE:LEAD" },
    });
    if (!research) throw new Error("no research");
    const agent = new Agent({
      ...faux.config,
      instructions: "ROLE:MAIN",
      subagents: [research.spec],
    });
    const conversation = new Conversation(
      "test-research",
      agent,
      { recordMessage() {}, touch() {} },
      research,
      log,
    );
    sink.push = (a) => conversation.researchActivity(a);
    sink.live = (key, live) => conversation.researchLive(key, live);
    const events: ServerEvent[] = [];
    conversation.subscribe((e) => events.push(e));
    return { conversation, events, seenByMain, agent, log, research };
  }
  const done = (events: ServerEvent[]) =>
    events.some((e) => e.t === "state" && !e.busy) &&
    events.some((e) => e.t === "assistant_end");
  async function until(events: ServerEvent[], ok: () => boolean) {
    const deadline = Date.now() + 8000;
    while (!ok()) {
      if (Date.now() > deadline)
        throw new Error(
          `timed out; events: ${events.map((e) => e.t).join(",")}`,
        );
      await Bun.sleep(10);
    }
  }

  test("the snapshot says deep research is available only for a chat that has the Research Agent", () => {
    expect(researchChat().conversation.snapshot().researchReady).toBe(true);
    const plain = new Conversation(
      "test-plain",
      new Agent({ ...fauxProvider(["hi"]).config }),
      { recordMessage() {}, touch() {} },
    );
    expect(plain.snapshot().researchReady).toBe(false);
  });

  test("the steps of the research are pushed under the reply that made the research call, each row added and then updated in place", async () => {
    const { conversation, events } = researchChat();
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () => done(events));
    const startReply = events.find(
      (e) =>
        e.t === "tool_start" && e.calls.some((c) => c.name === RESEARCH_TOOL),
    );
    expect(startReply).toBeDefined();
    const rows = events.filter(
      (e): e is Extract<ServerEvent, { t: "research" }> => e.t === "research",
    );
    expect(rows.length).toBeGreaterThan(0);
    // every row belongs to the reply that asked for the research
    expect(new Set(rows.map((r) => r.id))).toEqual(
      new Set([
        startReply && startReply.t === "tool_start" ? startReply.id : "",
      ]),
    );
    const search = rows.filter((r) => r.activity.kind === "search");
    expect(search.map((r) => r.activity.status)).toEqual(["running", "done"]);
    expect(search[0]?.activity.id).toBe(search[1]?.activity.id);
    expect(search[1]?.activity).toMatchObject({
      by: "Helper 1",
      label: "the query",
      detail: "1 result",
    });
    expect(
      rows.some(
        (r) =>
          r.activity.kind === "helper" && r.activity.label === "the one angle",
      ),
    ).toBe(true);
  });

  test("a browser that joins in the middle of a research sees what has happened so far", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { conversation, events } = researchChat(gate);
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () =>
      events.some((e) => e.t === "research" && e.activity.kind === "search"),
    );
    await Bun.sleep(30);
    const mid = conversation
      .snapshot()
      .messages.filter((m) => m.role === "assistant");
    const live = mid.find((m) => m.role === "assistant" && m.research);
    expect(
      live?.role === "assistant" &&
        live.research?.some(
          (a) => a.kind === "search" && a.status === "running",
        ),
    ).toBe(true);
    expect(live?.role === "assistant" && live.tools?.[0]).toMatchObject({
      name: RESEARCH_TOOL,
      status: "running",
    });
    open();
    await until(events, () => done(events));
  });

  test("a research that ends is saved with its helper and its steps, and a reloaded chat (a new conversation over the same history) shows them", async () => {
    const { conversation, events, agent, log, research } = researchChat();
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () => done(events));
    const saved = Object.values(log.load("test-research"))[0] ?? [];
    expect(saved.map((a) => [a.kind, a.by, a.status])).toEqual(
      expect.arrayContaining([
        ["helper", "lead", "done"],
        ["search", "Helper 1", "done"],
      ]),
    );
    expect(saved.find((a) => a.kind === "search")?.sources).toEqual([
      { url: "https://x.test" },
    ]);

    // a reload: nothing of the live reply is left, only what is saved
    const reopened = new Conversation(
      "test-research",
      agent,
      { recordMessage() {}, touch() {} },
      research,
      log,
    );
    const replies = reopened
      .snapshot()
      .messages.filter((m) => m.role === "assistant");
    const researched = replies.find(
      (m) =>
        m.role === "assistant" &&
        m.tools?.some((t) => t.name === RESEARCH_TOOL),
    );
    expect(
      researched?.role === "assistant" && researched.research?.map((a) => a.id),
    ).toEqual(saved.map((a) => a.id));
  });

  test("a research that is stopped is saved too, with what was going marked as stopped", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events, log } = researchChat(never);
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () =>
      events.some((e) => e.t === "research" && e.activity.kind === "search"),
    );
    conversation.stop();
    await until(events, () => done(events));
    const saved = Object.values(log.load("test-research"))[0] ?? [];
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.some((a) => a.status === "running")).toBe(false);
    expect(saved.find((a) => a.kind === "search")?.status).toBe("stopped");
  });

  test("a chat with no research saves nothing", async () => {
    const { conversation, events, log } = researchChat();
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () => done(events));
    expect(Object.keys(log.load("another-chat"))).toEqual([]);
  });

  const liveEvents = (events: ServerEvent[]) =>
    events.filter(
      (e): e is Extract<ServerEvent, { t: "research_live" }> =>
        e.t === "research_live",
    );

  test("what a helper says while it works reaches the page as it says it, and goes when the helper is done", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { conversation, events } = researchChat(gate);
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    // the helper has said something and is now waiting on its search
    await until(events, () =>
      liveEvents(events).some((e) =>
        e.live?.text?.includes("Looking at the prices"),
      ),
    );
    const helperRow = events.find(
      (e) => e.t === "research" && e.activity.kind === "helper",
    );
    const key = helperRow?.t === "research" ? helperRow.activity.id : "";
    const said = liveEvents(events).find((e) =>
      e.live?.text?.includes("Looking at the prices"),
    );
    // it is keyed by the helper's own row, and belongs to the reply that made the research call
    expect(said?.key).toBe(key);
    // someone who joins now sees it at once
    const joined = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant" && m.researchLive);
    expect(
      joined?.role === "assistant" && joined.researchLive?.[key]?.text,
    ).toContain("Looking at the prices");
    open();
    await until(events, () => done(events));
    // the helper ended: its live text was taken back, and the research's end left nothing behind
    expect(
      liveEvents(events).some((e) => e.key === key && e.live === null),
    ).toBe(true);
    expect(
      conversation
        .snapshot()
        .messages.some((m) => m.role === "assistant" && m.researchLive),
    ).toBe(false);
  });

  test("the Research Agent's own words, as it writes them, are taken from the main stream under the research call's id", async () => {
    const { conversation, events } = researchChat();
    const heard: [string, string | undefined][] = [];
    const real = conversation.researchLive.bind(conversation);
    conversation.researchLive = (key, live) => {
      heard.push([key, live.text]);
      real(key, live);
    };
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () => done(events));
    const callId = events
      .flatMap((e) => (e.t === "tool_start" ? e.calls : []))
      .find((c) => c.name === RESEARCH_TOOL)?.id;
    expect(
      heard.some(([key, text]) => key === callId && text?.includes("Summary")),
    ).toBe(true);
  });

  test("the Research Agent's words are taken back as soon as it acts: they are not 'now' while its helpers work", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events } = researchChat(never);
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () =>
      events.some((e) => e.t === "research" && e.activity.kind === "helper"),
    );
    const callId =
      events
        .flatMap((e) => (e.t === "tool_start" ? e.calls : []))
        .find((c) => c.name === RESEARCH_TOOL)?.id ?? "";
    conversation.researchLive(callId, {
      text: "I will split this into four tracks.",
    });
    const held = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant" && m.researchLive);
    expect(
      held?.role === "assistant" && held.researchLive?.[callId]?.text,
    ).toContain("four tracks");
    // it starts a search of its own: that turn of words is over
    conversation.researchActivity({
      id: "lead-step",
      kind: "search",
      by: "lead",
      label: "q",
      status: "running",
      at: Date.now(),
    });
    expect(
      liveEvents(events).some((e) => e.key === callId && e.live === null),
    ).toBe(true);
    const after = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant" && m.researchLive?.[callId]);
    expect(after).toBeUndefined();
    // a helper's step does not take back the Research Agent's words (they are not its turn)
    conversation.researchLive(callId, { text: "Now writing the report." });
    conversation.researchActivity({
      id: "helper-step",
      kind: "search",
      by: "Helper 1",
      label: "q",
      status: "running",
      at: Date.now(),
    });
    const kept = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant" && m.researchLive);
    expect(
      kept?.role === "assistant" && kept.researchLive?.[callId]?.text,
    ).toBe("Now writing the report.");
    conversation.stop();
    await until(events, () => done(events));
  });

  test("live text of something that is not an agent of the running research is ignored", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events } = researchChat(never);
    // nothing runs yet
    conversation.researchLive("anything", { text: "x" });
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () => liveEvents(events).length > 0);
    conversation.researchLive("not-a-helper", { text: "stray" });
    await Bun.sleep(300);
    expect(
      liveEvents(events).some(
        (e) => e.key === "not-a-helper" || e.key === "anything",
      ),
    ).toBe(false);
    const snap = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant" && m.researchLive);
    expect(
      snap?.role === "assistant" &&
        Object.keys(snap.researchLive ?? {}).includes("not-a-helper"),
    ).toBe(false);
    conversation.stop();
    await until(events, () => done(events));
  });

  test("a flood of live text is sent at a gentle pace, and the last word wins", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events } = researchChat(never);
    conversation.send({ text: "q", prompt: "q", attachments: [] });
    await until(events, () =>
      events.some((e) => e.t === "research" && e.activity.kind === "helper"),
    );
    const helperRow = events.find(
      (e) => e.t === "research" && e.activity.kind === "helper",
    );
    const key = helperRow?.t === "research" ? helperRow.activity.id : "";
    await Bun.sleep(400); // let what the scripted helper says on its own pass
    const before = liveEvents(events).filter((e) => e.key === key).length;
    for (let i = 1; i <= 200; i++)
      conversation.researchLive(key, { text: `word ${i}` });
    await Bun.sleep(450);
    const sent = liveEvents(events)
      .filter((e) => e.key === key)
      .slice(before);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThanOrEqual(5);
    expect(sent.at(-1)?.live?.text).toBe("word 200");
    conversation.stop();
    await until(events, () => done(events));
  });

  test("steps that arrive when no research is running are ignored (nothing to attach them to)", () => {
    const { conversation, events } = researchChat();
    conversation.researchActivity({
      id: "x",
      kind: "search",
      by: "lead",
      label: "stray",
      status: "running",
      at: 1,
    });
    expect(events.filter((e) => e.t === "research")).toHaveLength(0);
  });

  test("the research switch gives the Main Agent a one-message hint; without it nothing is added", async () => {
    const on = researchChat();
    on.conversation.send({
      text: "compare A and B",
      prompt: "compare A and B",
      attachments: [],
      research: true,
    });
    await until(on.events, () => done(on.events));
    expect(on.seenByMain[0]).toContain("Deep research");
    expect(on.seenByMain[0]).toContain(RESEARCH_TOOL);

    const off = researchChat();
    off.conversation.send({
      text: "compare A and B",
      prompt: "compare A and B",
      attachments: [],
      research: false,
    });
    await until(off.events, () => done(off.events));
    expect(off.seenByMain[0]).not.toContain("Deep research");
  });
});
