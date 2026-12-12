import { describe, expect, test } from "bun:test";
import type {
  AssistantMessage,
  ResearchActivity,
  ToolCallInfo,
} from "./protocol";
import { groupReplies, toolItems } from "./reply-groups";

const tool = (id: string, name = "get_datetime"): ToolCallInfo => ({
  id,
  name,
  args: {},
  status: "done",
});
const reply = (
  id: string,
  over: Partial<AssistantMessage> = {},
): AssistantMessage => ({
  role: "assistant",
  id,
  text: "",
  thinking: "",
  status: "done",
  ...over,
});
const shape = (rs: AssistantMessage[]) =>
  groupReplies(rs).map(
    (g) =>
      `${g.reply.id}${g.joined ? "~" : ""}${g.more.length ? `+${g.more.map((m) => m.id).join("+")}` : ""}`,
  );

describe("groupReplies", () => {
  test("tool-only turns in a row share one block: the first owns it, the rest are joined", () => {
    expect(
      shape([
        reply("a", { tools: [tool("1")] }),
        reply("b", { tools: [tool("2")] }),
        reply("c", { tools: [tool("3")] }),
      ]),
    ).toEqual(["a+b+c", "b~", "c~"]);
  });

  test("a turn with text, visible reasoning or hidden reasoning is something to see between, so it starts a block of its own", () => {
    const first = reply("a", { tools: [tool("1")] });
    expect(
      shape([
        first,
        reply("b", { text: "Now the second one.", tools: [tool("2")] }),
      ]),
    ).toEqual(["a", "b"]);
    expect(
      shape([first, reply("b", { thinking: "hmm", tools: [tool("2")] })]),
    ).toEqual(["a", "b"]);
    expect(
      shape([first, reply("b", { thinkingHidden: true, tools: [tool("2")] })]),
    ).toEqual(["a", "b"]);
  });

  test("the answer after the tools is its own reply, and a later tool turn does not reach back over it", () => {
    expect(
      shape([
        reply("a", { tools: [tool("1")] }),
        reply("b", { text: "Done." }),
        reply("c", { tools: [tool("2")] }),
      ]),
    ).toEqual(["a", "b", "c"]);
  });

  test("a turn that ended with a note (stopped, failed, cut off) closes its block: the next turn cannot join it", () => {
    for (const end of [
      { status: "stopped" as const },
      { status: "error" as const, error: "x" },
      { finishReason: "length" },
      { status: "streaming" as const },
    ]) {
      expect(
        shape([
          reply("a", { tools: [tool("1")], ...end }),
          reply("b", { tools: [tool("2")] }),
        ]),
      ).toEqual(["a", "b"]);
    }
  });

  test("a joined turn may itself be the one that was stopped: it joins, and its note still shows after the block", () => {
    expect(
      shape([
        reply("a", { tools: [tool("1")] }),
        reply("b", { tools: [tool("2")], status: "stopped" }),
      ]),
    ).toEqual(["a+b", "b~"]);
  });

  test("a turn with no tools never joins, a lone turn is a head, and nothing is nothing", () => {
    expect(shape([reply("a")])).toEqual(["a"]);
    expect(shape([reply("a"), reply("b", { tools: [tool("1")] })])).toEqual([
      "a",
      "b",
    ]);
    expect(groupReplies([])).toEqual([]);
  });
});

describe("toolItems", () => {
  const steps: ResearchActivity[] = [
    { id: "s1", kind: "search", by: "lead", label: "q", status: "done", at: 1 },
  ];

  test("the rows are the head's calls and then the joined replies' calls, in order", () => {
    const a = reply("a", { tools: [tool("1"), tool("2")] });
    const b = reply("b", { tools: [tool("3")] });
    expect(toolItems(a, [b]).map((i) => i.call.id)).toEqual(["1", "2", "3"]);
    expect(toolItems(a).map((i) => i.call.id)).toEqual(["1", "2"]);
    expect(toolItems(reply("x"))).toEqual([]);
  });

  test("what its agents are saying now goes with the research call too, and with no other call", () => {
    const live = { h1: { text: "Checking prices" } };
    const b = reply("b", {
      tools: [tool("2", "deep-research"), tool("3")],
      researchLive: live,
    });
    const items = toolItems(reply("a", { tools: [tool("1")] }), [b]);
    expect(items.map((i) => [i.call.id, i.live === live])).toEqual([
      ["1", false],
      ["2", true],
      ["3", false],
    ]);
  });

  test("what the Research Agent did goes with the research call of ITS reply, and with no other call", () => {
    const a = reply("a", { tools: [tool("1")] });
    const b = reply("b", {
      tools: [tool("2", "deep-research"), tool("3")],
      research: steps,
    });
    const items = toolItems(a, [b]);
    expect(
      items.map((i) => [i.call.id, i.research?.map((s) => s.id) ?? null]),
    ).toEqual([
      ["1", null],
      ["2", ["s1"]],
      ["3", null],
    ]);
  });

  describe("sub agents of the Main Agent", () => {
    const step = (id: string, call?: string): ResearchActivity => ({
      id,
      kind: "search",
      by: call ? "angle" : "lead",
      label: id,
      status: "done",
      at: 1,
      ...(call ? { call } : {}),
    });

    test("each sub agent call gets the steps tied to ITS id, side by side with others in one reply", () => {
      const r = reply("r", {
        tools: [
          tool("sp-a", "subagents"),
          tool("sp-b", "subagents"),
          tool("w", "web_search"),
        ],
        research: [step("a1", "sp-a"), step("b1", "sp-b"), step("a2", "sp-a")],
      });
      const items = toolItems(r);
      expect(
        items.map((i) => [i.call.id, i.research?.map((s) => s.id) ?? null]),
      ).toEqual([
        ["sp-a", ["a1", "a2"]],
        ["sp-b", ["b1"]],
        ["w", null],
      ]);
    });

    test("a research call never gets a sub agent's steps, and the live words go to both kinds of call", () => {
      const live = { "sp-a": { text: "Looking" } };
      const r = reply("r", {
        tools: [tool("dr", "deep-research"), tool("sp-a", "subagents")],
        research: [step("lead-1"), step("a1", "sp-a")],
        researchLive: live,
      });
      const [research, sub] = toolItems(r);
      expect(research?.research?.map((s) => s.id)).toEqual(["lead-1"]);
      expect(sub?.research?.map((s) => s.id)).toEqual(["a1"]);
      expect(research?.live).toBe(live);
      expect(sub?.live).toBe(live);
    });

    test("a close or list call has no steps (it only has the generic request and result)", () => {
      const r = reply("r", {
        tools: [tool("c1", "subagents")],
        research: [step("x", "someone-else")],
      });
      expect(toolItems(r)[0]?.research).toEqual([]);
    });
  });
});
