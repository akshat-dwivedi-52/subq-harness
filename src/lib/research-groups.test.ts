import { describe, expect, test } from "bun:test";
import type { ResearchActivity } from "./protocol";
import { groupResearch, stepCounts, stepsStatus } from "./research-groups";

const row = (
  id: string,
  kind: ResearchActivity["kind"],
  by: string,
  over: Partial<ResearchActivity> = {},
): ResearchActivity => ({
  id,
  kind,
  by,
  label: id,
  status: "done",
  at: 1,
  ...over,
});
const spawn = (
  id: string,
  worker: string,
  over: Partial<ResearchActivity> = {},
) => row(id, "helper", "lead", { worker, ...over });

describe("groupResearch", () => {
  test("every helper gets its own steps, in the order they happened, and the Research Agent keeps its own", () => {
    const view = groupResearch([
      spawn("p1", "Sub Agent 1"),
      spawn("p2", "Sub Agent 2"),
      row("a", "search", "Sub Agent 2"),
      row("b", "search", "Sub Agent 1"),
      row("c", "read", "Sub Agent 2"),
      row("d", "search", "lead"),
      row("e", "tool", "Sub Agent 1"),
    ]);
    expect(
      view.helpers.map((h) => [h.worker, h.steps.map((s) => s.id)]),
    ).toEqual([
      ["Sub Agent 1", ["b", "e"]],
      ["Sub Agent 2", ["a", "c"]],
    ]);
    expect(view.lead.map((s) => s.id)).toEqual(["d"]);
    expect(view.helpers[0]?.spawn?.id).toBe("p1");
  });

  test("a helper's status is its start row's; the start row is a row of the Research Agent's, not a step", () => {
    const view = groupResearch([
      spawn("p1", "Sub Agent 1", { status: "running" }),
      spawn("p2", "Sub Agent 2", { status: "error" }),
      spawn("p3", "Sub Agent 3"),
    ]);
    expect(view.helpers.map((h) => h.status)).toEqual([
      "running",
      "error",
      "done",
    ]);
    expect(view.lead).toEqual([]);
  });

  test("steps of a helper that has no start row still make a group, and its status comes from its steps", () => {
    const going = groupResearch([
      row("a", "search", "Sub Agent 3", { status: "running" }),
    ]);
    expect(going.helpers).toEqual([
      {
        worker: "Sub Agent 3",
        steps: [expect.objectContaining({ id: "a" })],
        status: "running",
      },
    ]);
    const ended = groupResearch([
      row("a", "search", "Sub Agent 3"),
      row("b", "read", "Sub Agent 3", { status: "error" }),
    ]);
    expect(ended.helpers[0]?.status).toBe("done");
    expect(ended.helpers[0]?.spawn).toBeUndefined();
  });

  test("how a set of steps stands: going while one is going, stopped if the research was stopped under it, otherwise done even if a step failed", () => {
    expect(
      stepsStatus([
        row("a", "search", "x"),
        row("b", "read", "x", { status: "running" }),
      ]),
    ).toBe("running");
    expect(
      stepsStatus([
        row("a", "search", "x"),
        row("b", "read", "x", { status: "stopped" }),
      ]),
    ).toBe("stopped");
    expect(
      stepsStatus([
        row("a", "search", "x"),
        row("b", "read", "x", { status: "error" }),
      ]),
    ).toBe("done");
    expect(stepsStatus([])).toBe("done");
    expect(
      groupResearch([row("a", "search", "Sub Agent 3", { status: "stopped" })])
        .helpers[0]?.status,
    ).toBe("stopped");
  });

  test("a start row that arrives after its helper's steps does not make a second group", () => {
    const view = groupResearch([
      row("a", "search", "Sub Agent 1"),
      spawn("p1", "Sub Agent 1"),
    ]);
    expect(view.helpers).toHaveLength(1);
    expect(view.helpers[0]?.spawn?.id).toBe("p1");
  });

  test("nothing in, nothing out", () => {
    expect(groupResearch([])).toEqual({ lead: [], helpers: [] });
  });
});

describe("stepCounts", () => {
  test("it counts what is there and says nothing about what is not", () => {
    const steps = [
      row("a", "search", "x"),
      row("b", "search", "x"),
      row("c", "read", "x"),
      row("d", "tool", "x"),
    ];
    expect(stepCounts(steps)).toBe("2 searches · 1 page · 1 other call");
    expect(stepCounts([row("a", "search", "x")])).toBe("1 search");
    expect(stepCounts([])).toBe("");
  });
});
