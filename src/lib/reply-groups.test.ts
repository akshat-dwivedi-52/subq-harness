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
    expect(items.map((i) => [i.call.id, i.research === steps])).toEqual([
      ["1", false],
      ["2", true],
      ["3", false],
    ]);
  });
});
