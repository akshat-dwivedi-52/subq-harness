import { describe, expect, test } from "bun:test";
import type { ResearchActivity } from "./protocol";
import {
  agentNameOfId,
  createSubAgentTracker,
  drivenAgent,
  launchedWorker,
} from "./subagents";

// Who made a call, as the SDK's hooks report it: the Main Agent by its own name, a sub agent by the name it was given.
const MAIN = { agentName: "subq", sessionId: "c-1" };
const sub = (name: string) => ({
  agentName: name,
  sessionId: `c-1-sub-${name}-1234abcd`,
});

const spawn = (id: string, name: string, task = "do it") => ({
  id,
  name: "subagents",
  arguments: { command: "spawn", name, task },
});
const message = (id: string, agentId: string) => ({
  id,
  name: "subagents",
  arguments: { command: "message", id: agentId, task: "and now this" },
});
const search = (id: string, query: string) => ({
  id,
  name: "web_search",
  arguments: { query },
});
const read = (id: string, url: string) => ({
  id,
  name: "web_fetch",
  arguments: { url },
});
const hits = (n: number) => ({
  results: Array.from({ length: n }, (_, i) => ({
    title: `T${i}`,
    url: `https://e.test/${i}`,
    snippet: `s${i}`,
  })),
});

function tracked() {
  const rows: ResearchActivity[] = [];
  let t = 1000;
  const tracker = createSubAgentTracker(
    (a) => rows.push(a),
    () => (t += 100),
  );
  const last = (id: string) => rows.filter((r) => r.id === id).at(-1);
  return { tracker, rows, last };
}

describe("drivenAgent", () => {
  test("a spawn is driven by the name it is given, a message by its id without the random tail; close, list and other tools drive nothing", () => {
    expect(drivenAgent(spawn("c", "pricing"))).toEqual({
      command: "spawn",
      name: "pricing",
    });
    expect(drivenAgent(message("m", "pricing-1a2b3c4d"))).toEqual({
      command: "message",
      name: "pricing",
    });
    expect(
      drivenAgent({
        id: "x",
        name: "subagents",
        arguments: { command: "close", id: "pricing-1a2b3c4d" },
      }),
    ).toBeUndefined();
    expect(
      drivenAgent({
        id: "x",
        name: "subagents",
        arguments: { command: "list" },
      }),
    ).toBeUndefined();
    expect(drivenAgent(search("s", "q"))).toBeUndefined();
    expect(drivenAgent(spawn("c", "  "))).toBeUndefined();
  });

  test("agentNameOfId cuts only an 8-character hex tail", () => {
    expect(agentNameOfId("pricing-1a2b3c4d")).toBe("pricing");
    expect(agentNameOfId("my-helper")).toBe("my-helper");
    expect(agentNameOfId("a-b-1a2b3c4d")).toBe("a-b");
  });
});

describe("createSubAgentTracker", () => {
  test("a sub agent's search is a row of the call that sent it to work: running, then done with its hits and how long it took", () => {
    const { tracker, rows, last } = tracked();
    tracker.before(spawn("spawn-1", "pricing"), MAIN);
    tracker.before(search("s1", "pro plan price"), sub("pricing"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "s1",
      kind: "search",
      by: "pricing",
      call: "spawn-1",
      label: "pro plan price",
      status: "running",
    });
    tracker.after(
      search("s1", "pro plan price"),
      { result: hits(3) },
      sub("pricing"),
    );
    expect(last("s1")).toMatchObject({
      status: "done",
      detail: "3 results",
      call: "spawn-1",
    });
    expect(last("s1")?.sources).toHaveLength(3);
    expect(last("s1")?.ms).toBeGreaterThan(0);
  });

  test("a page and any other tool are steps too, and a failure says why", () => {
    const { tracker, last } = tracked();
    tracker.before(spawn("sp", "a"), MAIN);
    tracker.before(read("r1", "https://e.test/doc"), sub("a"));
    tracker.after(
      read("r1", "https://e.test/doc"),
      { result: { title: "The doc", text: "Hello world" } },
      sub("a"),
    );
    expect(last("r1")).toMatchObject({
      kind: "read",
      detail: "The doc",
      text: "Hello world",
    });
    const clock = { id: "t1", name: "get_datetime", arguments: {} };
    tracker.before(clock, sub("a"));
    tracker.after(clock, { result: "Friday" }, sub("a"));
    expect(last("t1")).toMatchObject({
      kind: "tool",
      label: "get_datetime",
      text: "Friday",
    });
    tracker.before(read("r2", "https://e.test/x"), sub("a"));
    tracker.after(
      read("r2", "https://e.test/x"),
      { result: "Blocked: no", isError: true },
      sub("a"),
    );
    expect(last("r2")).toMatchObject({
      status: "error",
      detail: "Blocked: no",
    });
  });

  test("two sub agents working at once keep their steps apart, each under its own call", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("sp-a", "alpha"), MAIN);
    tracker.before(spawn("sp-b", "beta"), MAIN);
    tracker.before(search("x1", "one"), sub("beta"));
    tracker.before(search("x2", "two"), sub("alpha"));
    tracker.before(search("x3", "three"), sub("beta"));
    const owner = Object.fromEntries(rows.map((r) => [r.id, r.call]));
    expect(owner).toEqual({ x1: "sp-b", x2: "sp-a", x3: "sp-b" });
  });

  test("a later message to the same sub agent owns the steps it causes, not the start", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("sp", "pricing"), MAIN);
    tracker.before(search("s1", "first"), sub("pricing"));
    tracker.after(search("s1", "first"), { result: hits(1) }, sub("pricing"));
    tracker.after(
      spawn("sp", "pricing"),
      { result: "[worker pricing-1a2b3c4d] replied: ok" },
      MAIN,
    );
    tracker.before(message("msg", "pricing-1a2b3c4d"), MAIN);
    tracker.before(search("s2", "second"), sub("pricing"));
    expect(rows.find((r) => r.id === "s2")?.call).toBe("msg");
    expect(rows.find((r) => r.id === "s1")?.call).toBe("sp");
  });

  test("the Main Agent's own calls make no row, and a step from a sub agent nobody sent to work is ignored", () => {
    const { tracker, rows } = tracked();
    tracker.before(search("m1", "mine"), MAIN);
    tracker.after(search("m1", "mine"), { result: hits(1) }, MAIN);
    tracker.before(search("o1", "stray"), sub("nobody"));
    expect(rows).toEqual([]);
  });

  test("while a sub agent works, a second call for the same name is refused with a way out; once it has answered, the name is free", () => {
    const { tracker } = tracked();
    expect(tracker.refuse(spawn("sp1", "researcher"))).toBeUndefined();
    tracker.before(spawn("sp1", "researcher"), MAIN);
    const why = tracker.refuse(spawn("sp2", "Researcher"));
    expect(why).toMatch(/already working/);
    expect(why).toMatch(/different name/);
    // a message to the same sub agent while it works is refused as well
    expect(tracker.refuse(message("m", "researcher-1a2b3c4d"))).toMatch(
      /already working/,
    );
    // another name is fine, and so is the same one after the answer
    expect(tracker.refuse(spawn("sp3", "other"))).toBeUndefined();
    tracker.after(spawn("sp1", "researcher"), { result: "done" }, MAIN);
    expect(tracker.refuse(spawn("sp4", "researcher"))).toBeUndefined();
  });

  test("a failed start frees the name too", () => {
    const { tracker } = tracked();
    tracker.before(spawn("sp", "x"), MAIN);
    tracker.after(
      spawn("sp", "x"),
      { result: "Error: no task", isError: true },
      MAIN,
    );
    expect(tracker.refuse(spawn("sp2", "x"))).toBeUndefined();
  });
});

describe("a sub agent started in the background", () => {
  const spawn = (id: string, name: string) => ({
    id,
    name: "subagents",
    arguments: { command: "spawn", name, task: "look" },
  });
  const launched = (name: string) => ({
    xml: `[worker ${name}-1a2b3c4d] started in background (task ${name}-1a2b3c4d-0). Reply to the user now.`,
  });
  const worker = { agentName: "subq" };

  test("its steps still belong to the call that started it, and its name stays taken until it settles", () => {
    const rows: ResearchActivity[] = [];
    const tracker = createSubAgentTracker(
      (a) => rows.push(a),
      () => 1,
    );
    tracker.before(spawn("c1", "angle"), worker);
    tracker.after(spawn("c1", "angle"), { result: launched("angle") }, worker);
    tracker.before(
      { id: "w1", name: "web_search", arguments: { query: "q" } },
      { agentName: "angle" },
    );
    expect(rows.at(-1)).toMatchObject({
      id: "w1",
      call: "c1",
      status: "running",
    });
    expect(tracker.refuse(spawn("c2", "angle"))).toMatch(/already working/);
    tracker.settled("c1", "angle");
    expect(tracker.refuse(spawn("c2", "angle"))).toBeUndefined();
  });

  test("a start that failed frees its name at once", () => {
    const tracker = createSubAgentTracker(
      () => {},
      () => 1,
    );
    tracker.before(spawn("c1", "angle"), worker);
    tracker.after(
      spawn("c1", "angle"),
      { result: "Error: name taken", isError: true },
      worker,
    );
    expect(tracker.refuse(spawn("c2", "angle"))).toBeUndefined();
  });

  test("closing it frees its name", () => {
    const tracker = createSubAgentTracker(
      () => {},
      () => 1,
    );
    tracker.before(spawn("c1", "angle"), worker);
    tracker.after(spawn("c1", "angle"), { result: launched("angle") }, worker);
    tracker.before(
      {
        id: "c3",
        name: "subagents",
        arguments: { command: "close", id: "angle-1a2b3c4d" },
      },
      worker,
    );
    expect(tracker.refuse(spawn("c2", "angle"))).toBeUndefined();
  });

  test("the launch line is read from the SDK's answer, and any other answer is not a launch", () => {
    expect(launchedWorker(launched("angle"))).toBe("angle-1a2b3c4d");
    expect(
      launchedWorker("[worker angle-1a2b3c4d] replied:\nhi"),
    ).toBeUndefined();
    expect(launchedWorker(undefined)).toBeUndefined();
  });
});
