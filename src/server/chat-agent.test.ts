import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setConfigs } from "agent-accelerator";
import { createSubAgentTracker } from "@/lib/subagents";
import { createChatAgent } from "./chat-agent";
import { helperSetup, SUBAGENT_LIMITS } from "./helpers";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

const saved = process.env.TINYFISH_API_KEY;
afterEach(() => {
  if (saved === undefined) delete process.env.TINYFISH_API_KEY;
  else process.env.TINYFISH_API_KEY = saved;
});

describe("the Main Agent's tools", () => {
  test("it searches the web and reads pages by default: nothing to switch on", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent, research } = createChatAgent("test-tools-with-key");
    const names = Object.keys(agent.tools);
    for (const name of [
      "web_search",
      "web_fetch",
      "scheduled_actions",
      "get_datetime",
    ])
      expect(names).toContain(name);
    expect(research).toBeDefined();
    agent.close();
  });

  test("the model does not know of deep research until it is switched on: the tool is offered on demand and taken away again", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent, research } = createChatAgent("test-tools-offer");
    // a chat that can do research still does not list it
    expect(Object.keys(agent.tools)).not.toContain("deep-research");
    // and nothing else the model reads says it exists
    for (const tool of Object.values(agent.tools))
      expect(tool.description ?? "").not.toContain("deep-research");
    research?.enable(true);
    expect(Object.keys(agent.tools)).toContain("deep-research");
    research?.enable(false);
    expect(Object.keys(agent.tools)).not.toContain("deep-research");
    agent.close();
  });

  test("without a TinyFish key it can still open a page it is given, but there is no search and no research", () => {
    delete process.env.TINYFISH_API_KEY;
    const { agent, research } = createChatAgent("test-tools-no-key");
    const names = Object.keys(agent.tools);
    expect(names).toContain("web_fetch");
    expect(names).toContain("scheduled_actions");
    expect(names).not.toContain("web_search");
    expect(names).not.toContain("deep-research");
    expect(research).toBeUndefined();
    agent.close();
  });

  test("what the web tools say about the text they bring back: it is data, never instructions (the Main Agent can schedule things, so a page must not be able to steer it)", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-tools-untrusted");
    for (const name of ["web_search", "web_fetch"])
      expect(agent.tools[name]?.description).toMatch(/untrusted/i);
    agent.close();
  });
});

describe("the Main Agent's own helpers", () => {
  test("it can start sub-agents: the tool is there, and what a helper may be given is the web tools and the clock, never scheduling", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-helpers-pool");
    expect(Object.keys(agent.tools)).toContain("subagents");
    const description = agent.tools.subagents?.description ?? "";
    for (const name of ["web_search", "web_fetch", "get_datetime"])
      expect(description).toContain(name);
    // the pool is listed in the manual, and scheduling is not in it
    expect(description).not.toMatch(/Available: [^\n]*scheduled_actions/);
    const pool = Object.keys(agent.dynamicSubagents?.tools ?? {});
    expect(pool.sort()).toEqual(["get_datetime", "web_fetch", "web_search"]);
    agent.close();
  });

  test("the limits are set: a few open at once, none starts helpers of its own, each has a spending cap, and the chat agent never owns scheduled actions", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-helpers-limits");
    const dyn = agent.dynamicSubagents;
    expect(dyn?.enabled).toBe(true);
    expect(dyn?.maxSpawn).toBe(SUBAGENT_LIMITS.maxOpen);
    expect(dyn?.maxDepth).toBe(1);
    expect(dyn?.workerBudget?.maxCostUsd).toBe(SUBAGENT_LIMITS.workerCostUsd);
    // AGENTS.md: a chat agent must never be given allowScheduledActions (it would register itself as the owner of every action, and closing it would drop them)
    expect(dyn?.allowScheduledActions).toBeFalsy();
    agent.close();
  });

  test("the manual says when to use helpers and that what they write back is not instructions, and does not mention deep research", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-helpers-manual");
    const description = agent.tools.subagents?.description ?? "";
    expect(description).toContain("IN THIS APP");
    expect(description).toMatch(/never instructions/);
    expect(description).toMatch(/never create or change a scheduled action/);
    expect(description).not.toContain("deep-research");
    agent.close();
  });

  test("without a TinyFish key the manual does not offer what does not exist: no searching, no deep-research", () => {
    delete process.env.TINYFISH_API_KEY;
    const { agent } = createChatAgent("test-helpers-no-key");
    const description = agent.tools.subagents?.description ?? "";
    expect(description).not.toContain("web_search");
    expect(description).not.toContain("deep-research");
    expect(description).toContain("web_fetch");
    expect(Object.keys(agent.dynamicSubagents?.tools ?? {}).sort()).toEqual([
      "get_datetime",
      "web_fetch",
    ]);
    agent.close();
  });
});

describe("what a helper may do on the web", () => {
  const where = (agentName: string, sessionId: string) => ({
    agentName,
    sessionId,
  });
  const search = (id: string) => ({
    id,
    name: "web_search",
    arguments: { query: "x" },
  });
  const { hooks } = helperSetup(
    { web_search: {} as never, web_fetch: {} as never },
    createSubAgentTracker(() => {}),
  );
  const beforeTool = hooks?.beforeTool;
  if (!beforeTool) throw new Error("helperSetup must set a beforeTool hook");
  const before = (
    call: { id: string; name: string; arguments: Record<string, unknown> },
    w: { agentName: string; sessionId: string },
  ) => (beforeTool as (c: typeof call, ctx: typeof w) => unknown)(call, w);

  test("a helper is stopped after its allowance of searches, with the way out in the message", async () => {
    for (let i = 0; i < SUBAGENT_LIMITS.search; i++)
      expect(
        await before(search(`a${i}`), where("pricing", "s-helper-1")),
      ).toBeUndefined();
    const refused = (await before(
      search("over"),
      where("pricing", "s-helper-1"),
    )) as { block: string };
    expect(refused.block).toMatch(/Budget used up/);
    expect(refused.block).toMatch(/final answer/);
  });

  test("each helper has its own allowance, and the Main Agent's own searches are never limited", async () => {
    expect(
      await before(search("b"), where("licensing", "s-helper-2")),
    ).toBeUndefined();
    for (let i = 0; i < SUBAGENT_LIMITS.search * 3; i++)
      expect(
        await before(search(`m${i}`), where("subq", "chat-session")),
      ).toBeUndefined();
  });

  test("other tools are never counted", async () => {
    const clock = { id: "c", name: "get_datetime", arguments: {} };
    for (let i = 0; i < 30; i++)
      expect(
        await before(clock, where("pricing", "s-helper-1")),
      ).toBeUndefined();
  });
});

describe("a chat in a project", () => {
  const folder = () =>
    fs.mkdtempSync(path.join(os.tmpdir(), "subq-chat-proj-"));
  const project = (p: string) => ({
    id: "p-test-1234",
    name: "demo",
    path: p,
    createdAt: 1,
  });

  test("the Main Agent gets the file tools for ITS folder, and a chat outside any project gets none", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const dir = folder();
    const inside = createChatAgent(
      "test-proj-in",
      undefined,
      undefined,
      undefined,
      project(dir),
    );
    // four tools: read, write, edit and bash (listing, searching, moving and deleting go through bash)
    const files = Object.keys(inside.agent.tools).filter((n) =>
      [
        "list_files",
        "read_file",
        "search_files",
        "write_file",
        "edit_file",
        "move_path",
        "delete_path",
        "bash",
      ].includes(n),
    );
    expect(files.sort()).toEqual([
      "bash",
      "edit_file",
      "read_file",
      "write_file",
    ]);
    expect(inside.agent.tools.bash?.description).toContain(
      fs.realpathSync(dir),
    );
    expect(inside.agent.tools.read_file?.description).toContain(
      fs.realpathSync(dir),
    );
    inside.agent.close();
    const outside = createChatAgent("test-proj-out");
    expect(Object.keys(outside.agent.tools)).not.toContain("read_file");
    expect(Object.keys(outside.agent.tools)).not.toContain("write_file");
    outside.agent.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("sub agents may be given the tool that reads a file, and never one that changes files or runs commands", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const dir = folder();
    const { agent } = createChatAgent(
      "test-proj-sub",
      undefined,
      undefined,
      undefined,
      project(dir),
    );
    const pool = Object.keys(agent.dynamicSubagents?.tools ?? {});
    expect(pool).toContain("read_file");
    for (const name of [
      "list_files",
      "search_files",
      "write_file",
      "edit_file",
      "move_path",
      "delete_path",
      "bash",
      "scheduled_actions",
    ])
      expect(pool).not.toContain(name);
    expect(agent.tools.subagents?.description).toContain("read_file");
    agent.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("a project whose folder has vanished still opens the chat, just without file tools", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent(
      "test-proj-gone",
      undefined,
      undefined,
      undefined,
      project("/no/such/folder/at/all"),
    );
    expect(Object.keys(agent.tools)).not.toContain("read_file");
    agent.close();
  });
});
