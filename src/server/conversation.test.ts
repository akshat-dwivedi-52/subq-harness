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
import { createSubAgentTracker, MAIN_AGENT_NAME } from "@/lib/subagents";
import { createApprovals } from "./approvals";
import { hearSubAgents } from "./chat-agent";
import { Conversation } from "./conversation";
import { createFileTools } from "./files";
import { helperSetup } from "./helpers";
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
  // `wait` holds the helpers' searches; `holdLead` holds the LEAD between starting its helpers and waiting for them (a real lead spends minutes there, and a person can steer in that gap).
  function researchChat(wait?: Promise<void>, holdLead?: Promise<void>) {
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
          if (
            holdLead &&
            sys.includes("ROLE:LEAD") &&
            hasResult &&
            !JSON.stringify(req.body.messages).includes("hold.test") &&
            !JSON.stringify(req.body.messages).includes(
              "Every helper has answered",
            )
          )
            return {
              toolCalls: [
                { name: "web_search", arguments: { query: "lead-hold" } },
              ],
            };
          // the lead waits for its helpers before it writes (they run in the background)
          if (
            sys.includes("ROLE:LEAD") &&
            hasResult &&
            !req.body.messages.some((x: { content?: unknown }) =>
              String(x.content ?? "").includes("Every helper has answered"),
            )
          )
            return { toolCalls: [{ name: "wait_for_helpers", arguments: {} }] };
          if (sys.includes("ROLE:MAIN")) {
            seenByMain.push(req.lastUserText);
            // "steer it": the person asks for more while the research works, and the Main Agent passes it on with the research's id
            if (req.lastUserText === "steer it") {
              if (req.body.messages.at(-1)?.role === "tool")
                return "Passed on.";
              const id = /\[worker ([^\]\s]+)\] started/.exec(
                JSON.stringify(req.body.messages),
              )?.[1];
              return {
                toolCalls: [
                  {
                    name: RESEARCH_TOOL,
                    arguments: { task: "also cover pricing", id },
                  },
                ],
              };
            }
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
      execute: async ({ query }) => {
        if (query === "lead-hold") {
          await holdLead;
          return { results: [{ url: "https://hold.test" }] };
        }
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
    // as the app builds it: the research tool is not in the Main Agent's tools until a message is sent with the switch on
    const agent = new Agent({
      ...faux.config,
      instructions: "ROLE:MAIN",
    });
    research.attach(agent);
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
  // The research runs in the background: the chat's turn ends at its launch, and the research settles on its own later.
  const settled = (events: ServerEvent[]) =>
    events.some((e) => e.t === "subagent_done");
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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
      by: "Sub Agent 1",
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
    await until(events, () => done(events));
    const saved = Object.values(log.load("test-research"))[0] ?? [];
    expect(saved.map((a) => [a.kind, a.by, a.status])).toEqual(
      expect.arrayContaining([
        ["helper", "lead", "done"],
        ["search", "Sub Agent 1", "done"],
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
    await until(events, () =>
      events.some((e) => e.t === "research" && e.activity.kind === "search"),
    );
    conversation.stop();
    await until(events, () => settled(events));
    expect(events.find((e) => e.t === "subagent_done")).toMatchObject({
      status: "stopped",
    });
    const saved = Object.values(log.load("test-research"))[0] ?? [];
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.some((a) => a.status === "running")).toBe(false);
    expect(saved.find((a) => a.kind === "search")?.status).toBe("stopped");
  });

  test("the model is offered deep research only for a message sent with the switch on, and loses it again with the next message sent without it", async () => {
    const { conversation, events, agent } = researchChat();
    expect(agent.tools[RESEARCH_TOOL]).toBeUndefined();
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
    expect(agent.tools[RESEARCH_TOOL]).toBeDefined();
    await until(events, () => settled(events));
    // the research is over and the chat is idle: a message without the switch takes it away
    conversation.send({ text: "thanks", prompt: "thanks", attachments: [] });
    expect(agent.tools[RESEARCH_TOOL]).toBeUndefined();
    await until(events, () => done(events));
  });

  test("while a research is still working the tool stays, so it can be steered (and the person can chat on)", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events, agent } = researchChat(never);
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
    await until(events, () =>
      events.some((e) => e.t === "research" && e.activity.kind === "search"),
    );
    await until(events, () => events.some((e) => e.t === "state" && !e.busy));
    conversation.send({ text: "and?", prompt: "and?", attachments: [] });
    expect(agent.tools[RESEARCH_TOOL]).toBeDefined();
    conversation.stop();
    await until(events, () => settled(events));
  });

  test("steering a running research (a call with its id) does not reset it: the lead that was steered while it was between starting its helpers and waiting for them is still found by wait_for_helpers, and brings its report in", async () => {
    let openHelpers!: () => void;
    const helpers = new Promise<void>((resolve) => {
      openHelpers = resolve;
    });
    let openLead!: () => void;
    const lead = new Promise<void>((resolve) => {
      openLead = resolve;
    });
    const { conversation, events, research } = researchChat(helpers, lead);
    // count the resets: one belongs to starting the research, none to steering it
    let resets = 0;
    const reset = research.reset.bind(research);
    research.reset = () => {
      resets++;
      reset();
    };
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
    // the lead has started its helper and is now holding, before its wait
    await until(events, () =>
      events.some(
        (e) =>
          e.t === "research" &&
          e.activity.by === "lead" &&
          e.activity.label === "lead-hold",
      ),
    );
    await until(events, () => events.some((e) => e.t === "state" && !e.busy));
    expect(resets).toBe(1);
    const idle = events.filter((e) => e.t === "state" && !e.busy).length;
    // the person asks for more while it works: the Main Agent passes it on with the research's id
    conversation.send({
      text: "steer it",
      prompt: "steer it",
      attachments: [],
    });
    await until(
      events,
      () => events.filter((e) => e.t === "state" && !e.busy).length > idle,
    );
    expect(resets).toBe(1);
    // now the lead goes on to wait for its helper, which finishes
    openLead();
    openHelpers();
    await until(events, () => settled(events));
    const end = events.find((e) => e.t === "subagent_done");
    expect(end).toMatchObject({ status: "done" });
    expect(end && "text" in end ? end.text : "").toContain("## Summary");
  });

  test("a chat with no research saves nothing", async () => {
    const { conversation, events, log } = researchChat();
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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
    await until(events, () => settled(events));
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

  test("the Research Agent's own words, as it writes them, are heard from its call (the run that made the call is over by then), under the research call's id", async () => {
    const { conversation, events } = researchChat();
    const heard: [string, string | undefined][] = [];
    const real = conversation.researchLive.bind(conversation);
    conversation.researchLive = (key, live) => {
      heard.push([key, live.text]);
      real(key, live);
    };
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
    await until(events, () => settled(events));
    const callId = events
      .flatMap((e) => (e.t === "tool_start" ? e.calls : []))
      .find((c) => c.name === RESEARCH_TOOL)?.id;
    expect(
      heard.some(([key, text]) => key === callId && text?.includes("Summary")),
    ).toBe(true);
    // the Main Agent's run had already ended when it wrote them
    const ended = events.findIndex((e) => e.t === "state" && !e.busy);
    expect(ended).toBeGreaterThan(-1);
  });

  test("the Research Agent's words are taken back as soon as it acts: they are not 'now' while its helpers work", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events } = researchChat(never);
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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
      by: "Sub Agent 1",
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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
    conversation.send({
      text: "q",
      prompt: "q",
      attachments: [],
      research: true,
    });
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

describe("a chat whose Main Agent starts sub agents of its own", () => {
  // Main (ROLE:MAIN) starts sub agents; each (ROLE:WORKER) says a line, then searches. The search waits for the test, so the test can look in the middle.
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0))
      fs.rmSync(home, { recursive: true, force: true });
  });
  function subAgentChat(
    options: {
      wait?: Promise<void>;
      names?: string[];
      callId?: string;
      /** Where the agent saves its session (and so its records of background work); without it nothing is saved. */
      sessionsDir?: string;
    } = {},
  ) {
    const names = options.names ?? ["angle"];
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-conv-subagents-"));
    homes.push(home);
    const log = createResearchLog(home);
    const web_search = tool({
      name: "web_search",
      description: "s",
      input: z.object({ query: z.string() }),
      execute: async () => {
        await options.wait;
        return { results: [{ url: "https://x.test", title: "X" }] };
      },
    });
    const faux = fauxProvider(
      [
        (req) => {
          const sys = String(req.body.messages?.[0]?.content ?? "");
          const hasResult = req.body.messages.some(
            (m: { role: string }) => m.role === "tool",
          );
          // the lead waits for its helpers before it writes (they run in the background)
          if (
            sys.includes("ROLE:LEAD") &&
            hasResult &&
            !req.body.messages.some((x: { content?: unknown }) =>
              String(x.content ?? "").includes("Every helper has answered"),
            )
          )
            return { toolCalls: [{ name: "wait_for_helpers", arguments: {} }] };
          if (sys.includes("ROLE:MAIN"))
            return hasResult
              ? "Here is what they found."
              : {
                  toolCalls: names.map((name) => ({
                    ...(options.callId ? { id: options.callId } : {}),
                    name: "subagents",
                    arguments: {
                      command: "spawn",
                      name,
                      task: `look into ${name}`,
                      instructions: "ROLE:WORKER",
                      tools: ["web_search"],
                    },
                  })),
                };
          return hasResult
            ? "found it"
            : {
                text: "Checking the prices first. ",
                toolCalls: [
                  { name: "web_search", arguments: { query: "the query" } },
                ],
              };
        },
      ],
      { repeatLast: true } as never,
    );
    const sink: { step: (a: ResearchActivity) => void } = { step: () => {} };
    const tracker = createSubAgentTracker((a) => sink.step(a));
    const setup = helperSetup({ web_search }, tracker);
    const agent = new Agent({
      ...faux.config,
      // the name the app gives its Main Agent: the hooks tell its calls from its sub agents' by it
      name: MAIN_AGENT_NAME,
      instructions: "ROLE:MAIN",
      tools: { web_search },
      ...(options.sessionsDir ? { persist: { dir: options.sessionsDir } } : {}),
      ...setup,
      dynamicSubagents: {
        ...setup.dynamicSubagents,
        model: faux.config.model,
      },
    });
    const conversation = new Conversation(
      "test-subagents",
      agent,
      { recordMessage() {}, touch() {} },
      undefined,
      log,
      undefined,
      undefined,
      undefined,
      options.sessionsDir,
    );
    sink.step = (a) => conversation.subAgentStep(a);
    // as the app does: what a sub agent says is taken from its call, not from the run's stream (the run is over when it is still working)
    hearSubAgents(agent, (key, live) => conversation.researchLive(key, live));
    conversation.subscribe(() => {});
    const events: ServerEvent[] = [];
    conversation.subscribe((e) => events.push(e));
    return { conversation, events, agent, log };
  }
  // A background sub agent settles after the Main Agent has answered (the run is over by then): wait for it.
  const isDone = (events: ServerEvent[]) =>
    events.some((e) => e.t === "subagent_done");
  const isRunEnded = (events: ServerEvent[]) =>
    events.some((e) => e.t === "state" && !e.busy);
  async function waitFor(events: ServerEvent[], ok: () => boolean) {
    const deadline = Date.now() + 8000;
    while (!ok()) {
      if (Date.now() > deadline)
        throw new Error(
          `timed out; events: ${events.map((e) => e.t).join(",")}`,
        );
      await Bun.sleep(10);
    }
  }
  const steps = (events: ServerEvent[]) =>
    events.filter(
      (e): e is Extract<ServerEvent, { t: "research" }> => e.t === "research",
    );
  const spawnCall = (events: ServerEvent[]) => {
    const start = events.find((e) => e.t === "tool_start");
    return start?.t === "tool_start"
      ? { replyId: start.id, calls: start.calls }
      : { replyId: "", calls: [] };
  };

  test("what a sub agent does shows under the call that started it: the step is added, then updated in place, on the reply that made the call", async () => {
    const { conversation, events } = subAgentChat();
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    const { replyId, calls } = spawnCall(events);
    expect(calls).toHaveLength(1);
    const rows = steps(events);
    expect(rows.map((r) => r.activity.status)).toEqual(["running", "done"]);
    expect(new Set(rows.map((r) => r.id))).toEqual(new Set([replyId]));
    expect(rows[1]?.activity).toMatchObject({
      kind: "search",
      by: "angle",
      call: calls[0]?.id,
      label: "the query",
      detail: "1 result",
    });
  });

  test("every reply reports how long its own turn took, not only the last one", async () => {
    const { conversation, events } = subAgentChat();
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    await waitFor(events, () => isRunEnded(events));
    const ends = events.filter((e) => e.t === "assistant_end");
    expect(ends.length).toBeGreaterThanOrEqual(2);
    for (const end of ends)
      expect(typeof (end.t === "assistant_end" && end.durationMs)).toBe(
        "number",
      );
  });

  test("a task that took several runs says how long the WHOLE of it took on the reply that ends it (SDK 1.6.0 `timing.work`), once, and a reloaded chat says it too", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { conversation, events, agent } = subAgentChat({ wait: gate });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    // the run that started the sub agent is over in a moment; the sub agent is still working
    await waitFor(events, () => isRunEnded(events));
    expect(events.some((e) => e.t === "work")).toBe(false);
    await Bun.sleep(400);
    open();
    await waitFor(events, () => isDone(events));
    await waitFor(events, () => events.some((e) => e.t === "work"));
    const works = events.filter(
      (e): e is Extract<ServerEvent, { t: "work" }> => e.t === "work",
    );
    expect(works).toHaveLength(1);
    const ends = events.filter(
      (e): e is Extract<ServerEvent, { t: "assistant_end" }> =>
        e.t === "assistant_end",
    );
    const last = ends[ends.length - 1];
    // it goes to the reply that ended the task, and covers the time the sub agent was working, which the first run's own turn does not
    expect(works[0]?.id).toBe(last?.id);
    const first = ends[0];
    expect(works[0]?.ms).toBeGreaterThanOrEqual(400);
    expect(works[0]?.ms).toBeGreaterThan((first?.durationMs ?? 0) + 300);
    // and after a reload the same figure comes with the history
    const reloaded = new Conversation(
      "test-subagents-reloaded",
      agent,
      { recordMessage() {}, touch() {} },
      undefined,
      createResearchLog(fs.mkdtempSync(path.join(os.tmpdir(), "subq-w-"))),
    ).snapshot();
    const withWork = reloaded.messages.filter(
      (m) => m.role === "assistant" && m.workMs !== undefined,
    );
    expect(withWork).toHaveLength(1);
    expect(withWork[0] && "workMs" in withWork[0] && withWork[0].workMs).toBe(
      works[0]?.ms,
    );
  });

  test("a background sub agent's row says how long IT worked (not the ~2 ms its launch call took): live when it answers, and again after a reload", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-s-"));
    homes.push(sessionsDir);
    const { conversation, events, agent, log } = subAgentChat({
      wait: gate,
      sessionsDir,
    });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isRunEnded(events));
    const { calls } = spawnCall(events);
    const callId = calls[0]?.id ?? "";
    const callOf = (snapshot: ReturnType<Conversation["snapshot"]>) =>
      snapshot.messages
        .flatMap((m) => (m.role === "assistant" ? (m.tools ?? []) : []))
        .find((t) => t.id === callId);
    // while it works the row has NO time (the launch call's own milliseconds are not it), also for a page that opens now
    expect(callOf(conversation.snapshot())?.status).toBe("running");
    expect(callOf(conversation.snapshot())?.durationMs).toBeUndefined();
    await Bun.sleep(400);
    open();
    await waitFor(events, () => isDone(events));
    const done = events.find(
      (e): e is Extract<ServerEvent, { t: "subagent_done" }> =>
        e.t === "subagent_done",
    );
    expect(done?.durationMs).toBeGreaterThanOrEqual(400);
    // a page that joins now reads it from the hub
    expect(callOf(conversation.snapshot())?.durationMs).toBe(done?.durationMs);
    // and a chat opened again (a conversation that has not seen it happen) reads it from the SDK's saved record of the work
    await waitFor(events, () => events.some((e) => e.t === "state" && !e.busy));
    const reloaded = new Conversation(
      "test-subagents-reloaded",
      agent,
      { recordMessage() {}, touch() {} },
      undefined,
      log,
      undefined,
      undefined,
      undefined,
      sessionsDir,
    ).snapshot();
    const took = callOf(reloaded)?.durationMs;
    expect(took).toBeGreaterThanOrEqual(400);
    // the hub's clock and the SDK's differ by a few milliseconds, never by more
    expect(Math.abs((took ?? 0) - (done?.durationMs ?? 0))).toBeLessThan(250);
    // a chat that saves nothing has no record: no time, and no crash
    const unsaved = new Conversation(
      "test-subagents-unsaved",
      agent,
      { recordMessage() {}, touch() {} },
      undefined,
      log,
      undefined,
      undefined,
      undefined,
      path.join(sessionsDir, "nowhere"),
    ).snapshot();
    expect(callOf(unsaved)?.durationMs).toBeUndefined();
  });

  test("what a background sub agent says as it works reaches the page under its call's id, after the run that started it has ended, and goes when it has answered", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { conversation, events } = subAgentChat({ wait: gate });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isRunEnded(events));
    const { calls } = spawnCall(events);
    const live = () =>
      events.filter(
        (e): e is Extract<ServerEvent, { t: "research_live" }> =>
          e.t === "research_live" && e.key === calls[0]?.id,
      );
    // the Main Agent has answered; the sub agent is still waiting on its search, and its words arrive
    await waitFor(events, () =>
      live().some((e) => e.live?.text?.includes("Checking the prices")),
    );
    const joined = conversation
      .snapshot()
      .messages.find((m) => m.role === "assistant" && m.researchLive);
    expect(
      joined?.role === "assistant" &&
        joined.researchLive?.[calls[0]?.id ?? ""]?.text,
    ).toContain("Checking the prices");
    open();
    await waitFor(events, () => isDone(events));
    expect(live().some((e) => e.live === null)).toBe(true);
  });

  test("a sub agent runs in the background: the chat is free while it works, its row stays running, and it gets its answer when it settles", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { conversation, events } = subAgentChat({ wait: gate });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    // the Main Agent answers as soon as the sub agent has started: the run is over while the sub agent is still at its first search
    await waitFor(events, () => steps(events).length > 0 && isRunEnded(events));
    const { calls } = spawnCall(events);
    expect(calls).toHaveLength(1);
    const snap = conversation.snapshot();
    expect(snap.busy).toBe(false);
    const row = snap.messages
      .flatMap((m) => (m.role === "assistant" ? (m.tools ?? []) : []))
      .find((t) => t.id === calls[0]?.id);
    expect(row?.status).toBe("running");
    expect(events.some((e) => e.t === "subagent_done")).toBe(false);
    open();
    await waitFor(events, () => isDone(events));
    const settled = events.find((e) => e.t === "subagent_done");
    expect(settled).toMatchObject({
      t: "subagent_done",
      callId: calls[0]?.id,
      status: "done",
      text: "found it",
    });
    const after = conversation
      .snapshot()
      .messages.flatMap((m) => (m.role === "assistant" ? (m.tools ?? []) : []))
      .find((t) => t.id === calls[0]?.id);
    expect(after).toMatchObject({ status: "done", result: "found it" });
    // the chat was idle when it settled: the Main Agent answers it by itself, as a reply of its own
    await waitFor(
      events,
      () => events.filter((e) => e.t === "assistant_end").length >= 2,
    );
    await waitFor(events, () => isRunEnded(events));
    const woke = events.filter((e) => e.t === "assistant_start");
    expect(woke.length).toBeGreaterThanOrEqual(2);
    expect(events.filter((e) => e.t === "user")).toHaveLength(1);
  });

  test("the steps are saved under the call's id when it ends, and a reloaded chat shows them on the reply that made the call", async () => {
    const { conversation, events, agent, log } = subAgentChat();
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    const { calls } = spawnCall(events);
    const saved = log.load("test-subagents")[calls[0]?.id ?? ""] ?? [];
    expect(saved.map((a) => [a.kind, a.by, a.status, a.call])).toEqual([
      ["search", "angle", "done", calls[0]?.id],
    ]);
    const reopened = new Conversation(
      "test-subagents",
      agent,
      { recordMessage() {}, touch() {} },
      undefined,
      log,
    );
    const replies = reopened
      .snapshot()
      .messages.filter((m) => m.role === "assistant");
    const withSteps = replies.find((m) => m.role === "assistant" && m.research);
    expect(
      withSteps?.role === "assistant" && withSteps.research?.map((a) => a.id),
    ).toEqual(saved.map((a) => a.id));
  });

  test("two sub agents at once each keep their own steps, saved under their own calls", async () => {
    const { conversation, events, log } = subAgentChat({
      names: ["alpha", "beta"],
    });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    const { calls } = spawnCall(events);
    expect(calls).toHaveLength(2);
    const byCall = Object.fromEntries(
      calls.map((c) => [
        String((c.args as { name?: string }).name),
        (log.load("test-subagents")[c.id] ?? []).map((a) => a.by),
      ]),
    );
    expect(byCall).toEqual({ alpha: ["alpha"], beta: ["beta"] });
  });

  test("a stop in the middle is saved too: what was going is marked stopped", async () => {
    const never = new Promise<void>(() => {});
    const { conversation, events, log } = subAgentChat({ wait: never });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => steps(events).length > 0);
    conversation.stop();
    await waitFor(events, () => isDone(events));
    const { calls } = spawnCall(events);
    const saved = log.load("test-subagents")[calls[0]?.id ?? ""] ?? [];
    expect(saved.map((a) => a.status)).toEqual(["stopped"]);
  });

  test("a step that arrives before its call has been announced waits for it, and then appears in order", async () => {
    const { conversation, events } = subAgentChat({ callId: "call-known" });
    // the sub agent was quicker than the announcement: nothing is running yet, so the hub cannot place this step
    const early = {
      id: "early-1",
      kind: "search" as const,
      by: "angle",
      call: "call-known",
      label: "early",
      at: 1,
    };
    conversation.subAgentStep({ ...early, status: "running" });
    conversation.subAgentStep({
      ...early,
      status: "done",
      detail: "1 result",
      ms: 5,
    });
    expect(steps(events)).toHaveLength(0);
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    const got = steps(events).filter((r) => r.activity.id === "early-1");
    expect(got.map((r) => r.activity.status)).toEqual(["running", "done"]);
    // they came after the call was announced, on the reply that made it
    const startAt = events.findIndex((e) => e.t === "tool_start");
    const firstEarly = events.findIndex(
      (e) => e.t === "research" && e.activity.id === "early-1",
    );
    expect(firstEarly).toBeGreaterThan(startAt);
  });

  test("a step whose call never comes is dropped when the run ends, not kept for the next one", async () => {
    const { conversation, events } = subAgentChat();
    conversation.subAgentStep({
      id: "stray",
      kind: "search",
      by: "ghost",
      call: "call-that-never-comes",
      label: "stray",
      status: "running",
      at: 1,
    });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    expect(steps(events).some((r) => r.activity.id === "stray")).toBe(false);
  });

  test("a second sub agent of the same name while the first works is refused with the reason, and shows no steps of its own", async () => {
    const { conversation, events } = subAgentChat({ names: ["same", "same"] });
    conversation.send({ text: "go", prompt: "go", attachments: [] });
    await waitFor(events, () => isDone(events));
    const end = events.find((e) => e.t === "tool_end");
    const results = end?.t === "tool_end" ? end.results : [];
    expect(
      results.filter((r) => r.isError || /already working/.test(r.result)),
    ).toHaveLength(1);
    expect(
      results.find((r) => /already working/.test(r.result))?.result,
    ).toMatch(/different name/);
    // only the one that ran made steps
    expect(new Set(steps(events).map((r) => r.activity.call)).size).toBe(1);
  });
});

describe("a chat whose file tools ask before changing anything", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const f of folders.splice(0))
      fs.rmSync(f, { recursive: true, force: true });
  });
  // The Main Agent asks to write hello.txt with a fixed call id; after the tool's result it answers.
  function approvalChat() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-conv-approve-"));
    folders.push(dir);
    const approvals = createApprovals();
    const tools = createFileTools(dir, { gate: approvals.gate });
    const faux = fauxProvider(
      [
        (req) => {
          const hasResult = req.body.messages.some(
            (m: { role: string }) => m.role === "tool",
          );
          return hasResult
            ? "All done."
            : {
                toolCalls: [
                  {
                    id: "call-w1",
                    name: "write_file",
                    arguments: { path: "hello.txt", content: "hi\n" },
                  },
                ],
              };
        },
      ],
      { repeatLast: true } as never,
    );
    const agent = new Agent({ ...faux.config, name: MAIN_AGENT_NAME, tools });
    const conversation = new Conversation(
      "test-approvals",
      agent,
      { recordMessage() {}, touch() {} },
      undefined,
      undefined,
      undefined,
      approvals,
    );
    const events: ServerEvent[] = [];
    conversation.subscribe((e) => events.push(e));
    return { conversation, events, dir, approvals };
  }
  const asked = (events: ServerEvent[]) =>
    events.flatMap((e) => (e.t === "approval" ? [e.approval] : []));
  const ended = (events: ServerEvent[]) =>
    events.some((e) => e.t === "state" && !e.busy) &&
    events.some((e) => e.t === "assistant_end");
  async function until(ok: () => boolean) {
    const deadline = Date.now() + 8000;
    while (!ok()) {
      if (Date.now() > deadline) throw new Error("timed out");
      await Bun.sleep(10);
    }
  }

  test("the question reaches the page with the tool call it is about, the file waits, and a page that joins now sees the question", async () => {
    const { conversation, events, dir } = approvalChat();
    conversation.send({
      text: "write it",
      prompt: "write it",
      attachments: [],
    });
    await until(() => asked(events).length === 1);
    const q = asked(events)[0];
    expect(q).toMatchObject({
      tool: "write_file",
      kind: "edit",
      callId: "call-w1",
    });
    expect(q?.title).toBe("Create hello.txt (1 line)");
    // it is the id of the call the page is told about
    const start = events.find((e) => e.t === "tool_start");
    expect(start?.t === "tool_start" && start.calls.map((c) => c.id)).toEqual([
      "call-w1",
    ]);
    expect(fs.existsSync(path.join(dir, "hello.txt"))).toBe(false);
    const snap = conversation.snapshot();
    expect(snap.approvals.map((a) => a.id)).toEqual([q?.id]);
    expect(snap.approvalMode).toBe("manual");
  });

  test("Allow writes the file, closes the question for everyone and lets the run finish", async () => {
    const { conversation, events, dir } = approvalChat();
    conversation.send({
      text: "write it",
      prompt: "write it",
      attachments: [],
    });
    await until(() => asked(events).length === 1);
    expect(conversation.answerApproval(asked(events)[0]?.id ?? "", "yes")).toBe(
      true,
    );
    await until(() => ended(events));
    expect(fs.readFileSync(path.join(dir, "hello.txt"), "utf8")).toBe("hi\n");
    expect(
      events.some((e) => e.t === "approval_done" && e.decision === "yes"),
    ).toBe(true);
    expect(conversation.snapshot().approvals).toEqual([]);
    expect(conversation.answerApproval(asked(events)[0]?.id ?? "", "yes")).toBe(
      false,
    );
  });

  test("Deny writes nothing and ends the run at once, with no further model turn", async () => {
    const { conversation, events, dir } = approvalChat();
    conversation.send({
      text: "write it",
      prompt: "write it",
      attachments: [],
    });
    await until(() => asked(events).length === 1);
    conversation.answerApproval(asked(events)[0]?.id ?? "", "no");
    await until(() => ended(events));
    expect(fs.existsSync(path.join(dir, "hello.txt"))).toBe(false);
    const end = events.filter((e) => e.t === "tool_end").at(-1);
    expect(end?.t === "tool_end" && end.results[0]?.result).toMatch(
      /declined writing hello\.txt/,
    );
    expect(
      events.some((e) => e.t === "text" && e.delta.includes("All done")),
    ).toBe(false);
  });

  test("Stop while a question is open declines it: nothing is written and nothing is left waiting", async () => {
    const { conversation, events, dir } = approvalChat();
    conversation.send({
      text: "write it",
      prompt: "write it",
      attachments: [],
    });
    await until(() => asked(events).length === 1);
    conversation.stop();
    await until(() => ended(events));
    expect(fs.existsSync(path.join(dir, "hello.txt"))).toBe(false);
    expect(conversation.snapshot().approvals).toEqual([]);
  });

  test("with edits let through, the file is written without a question, and every page is told of the mode", async () => {
    const { conversation, events, dir } = approvalChat();
    conversation.setApprovalMode("accept-edits");
    expect(
      events.some((e) => e.t === "approval_mode" && e.mode === "accept-edits"),
    ).toBe(true);
    expect(conversation.snapshot().approvalMode).toBe("accept-edits");
    conversation.send({
      text: "write it",
      prompt: "write it",
      attachments: [],
    });
    await until(() => ended(events));
    expect(asked(events)).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, "hello.txt"), "utf8")).toBe("hi\n");
  });

  test("a chat without a project has no questions and says so in its snapshot", () => {
    const plain = new Conversation(
      "test-no-approvals",
      new Agent({ ...fauxProvider(["hi"]).config }),
      { recordMessage() {}, touch() {} },
    );
    expect(plain.snapshot().approvals).toEqual([]);
    expect(plain.answerApproval("ap-x", "yes")).toBe(false);
  });
});
