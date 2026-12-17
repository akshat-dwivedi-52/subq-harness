import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setConfigs } from "agent-accelerator";
import { createSubAgentTracker } from "@/lib/subagents";
import { createChatAgent } from "./chat-agent";
import { helperSetup, SUBAGENT_LIMITS } from "./helpers";
import { sandboxStatus } from "./sandbox";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

const real = await sandboxStatus();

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

describe("code mode in a chat", () => {
  const folder = () =>
    fs.mkdtempSync(path.join(os.tmpdir(), "subq-chat-code-"));

  test("the Main Agent can write programs, and they can call only tools that change nothing", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-code-tools");
    const run = agent.tools.run_code;
    expect(run).toBeDefined();
    const text = run?.description ?? "";
    for (const callable of ["web_search(", "web_fetch(", "get_datetime("])
      expect(text).toContain(callable);
    // not the scheduling tool (a page must not be able to make something get scheduled), and nothing that changes files or runs commands
    for (const never of [
      "scheduled_actions",
      "write_file",
      "edit_file",
      "bash(",
      "read_file(",
    ])
      expect(text).not.toContain(never);
    expect(text).not.toContain("deep-research");
    agent.close();
  });

  test("in a project a program may read files, still never change them or run commands", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const dir = folder();
    const { agent } = createChatAgent(
      "test-code-project",
      undefined,
      undefined,
      undefined,
      { id: "p-code-1234", name: "demo", path: dir, createdAt: 1 },
    );
    const text = agent.tools.run_code?.description ?? "";
    expect(text).toContain("read_file(");
    for (const never of [
      "write_file",
      "edit_file",
      "bash(",
      "scheduled_actions",
    ])
      expect(text).not.toContain(never);
    agent.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("without a TinyFish key a program still has the page fetcher, and no search", () => {
    delete process.env.TINYFISH_API_KEY;
    const { agent } = createChatAgent("test-code-nokey");
    const text = agent.tools.run_code?.description ?? "";
    expect(text).toContain("web_fetch(");
    expect(text).not.toContain("web_search(");
    agent.close();
  });

  test("sub agents have no code mode: a page they read must not be able to make them run programs", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-code-sub");
    expect(Object.keys(agent.dynamicSubagents?.tools ?? {})).not.toContain(
      "run_code",
    );
    expect(agent.tools.subagents?.description).not.toContain("run_code");
    agent.close();
  });
});

describe("the REPL of a chat", () => {
  const ctx = {
    toolCallId: "call-1",
    log() {},
    stop(reason: string): never {
      throw new Error(reason);
    },
  };

  test("the manual says what each session has: the web functions in the default one, only the offline ones in the one that reads files", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-repl-manual");
    const text = agent.tools.run_code?.description ?? "";
    expect(text).toContain("web_search(args");
    expect(text).toContain("where `tools` has only get_datetime");
    expect(text).toContain("the home folder");
    agent.close();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-chat-repl-"));
    const inProject = createChatAgent(
      "test-repl-manual-project",
      undefined,
      undefined,
      undefined,
      { id: "p-repl-1234", name: "demo", path: dir, createdAt: 1 },
    );
    const projectText = inProject.agent.tools.run_code?.description ?? "";
    // in a project read_file is declared (for the default session), and still not in the one that reads files directly
    expect(projectText).toContain("read_file(args");
    expect(projectText).toContain("where `tools` has only get_datetime");
    expect(projectText).toContain("the project folder");
    inProject.agent.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  (real.sandboxed ? test : test.skip)(
    "closing the chat's agent ends its REPL process and removes its folder",
    async () => {
      process.env.TINYFISH_API_KEY = "test-key";
      await Bun.sleep(300);
      const before = new Set(
        fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("subq-code-")),
      );
      const { agent } = createChatAgent("test-repl-close");
      const run = agent.tools.run_code;
      expect(
        await run?.execute({ code: "var kept = 21; kept * 2" }, ctx),
      ).toContain("Value:\n42");
      // a second call in the same chat sees what the first one defined
      expect(await run?.execute({ code: "kept" }, ctx)).toContain("Value:\n21");
      const mine = fs
        .readdirSync(os.tmpdir())
        .filter((n) => n.startsWith("subq-code-") && !before.has(n));
      expect(mine).toHaveLength(1);
      agent.close();
      await Bun.sleep(500);
      expect(fs.readdirSync(os.tmpdir())).not.toContain(mine[0]);
    },
    20_000,
  );
});
