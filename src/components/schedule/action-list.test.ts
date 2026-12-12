import { describe, expect, test } from "bun:test";
import type { ScheduledAction } from "@/lib/schedule";
import { filterActions, lastCell, nextCell, summarize } from "./ActionList";

const NOW = new Date(2026, 11, 11, 9, 0); // Friday, December 11, 2026, 9:00 AM
const local = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
};
const at = (days: number, h: number, m = 0) =>
  new Date(2026, 11, 11 + days, h, m);

const action = (over: Partial<ScheduledAction> = {}): ScheduledAction =>
  ({
    id: "a-123456",
    name: "Morning news",
    agent: "scheduler-host",
    instructions: "i",
    task: "Summarize the news.",
    tools: [],
    schedule: {
      timeToDeliver: "00:08:00",
      meridiem: "AM",
      startCookingInAdvance: "00:00:10",
    },
    state: "waiting",
    nextCookAt: null,
    nextDeliverAt: local(at(1, 8)),
    createdAt: local(at(-5, 10)),
    running: false,
    ...over,
  }) as ScheduledAction;

describe("the next-run cell", () => {
  test("a waiting action says when, and how long from now", () => {
    expect(nextCell(action(), NOW)).toEqual({
      main: "Tomorrow at 8:00 AM",
      sub: "in 23 h",
    });
  });

  test("a running action says so, and when it started", () => {
    const running = action({
      state: "cooking",
      running: true,
      current: {
        cookStartedAt: local(at(0, 8, 50)),
        deliverAt: local(at(0, 9, 5)),
      },
    });
    expect(nextCell(running, NOW)).toEqual({
      main: "Running now",
      sub: "Started today at 8:50 AM",
      tone: "live",
    });
  });

  test("a missed action says it was due, and that it needs a decision", () => {
    const missed = action({ state: "missed", nextDeliverAt: local(at(0, 7)) });
    expect(nextCell(missed, NOW)).toEqual({
      main: "Was due today at 7:00 AM",
      sub: "Needs a decision",
      tone: "warn",
    });
  });

  test("a finished one-shot has no next run", () => {
    expect(
      nextCell(action({ state: "done", nextDeliverAt: null }), NOW),
    ).toEqual({ main: "–", tone: "quiet" });
  });
});

describe("the last-run cell", () => {
  test("never run", () => {
    expect(lastCell(action(), NOW)).toEqual({
      main: "Never run",
      tone: "quiet",
    });
  });

  test("a run that worked, one that was late, and one that failed", () => {
    const ran = (status: "ok" | "failed", late = false) =>
      action({
        lastRun: {
          status,
          file: "x.md",
          deliverAt: local(at(0, 8)),
          deliveredAt: local(at(0, 8)),
          late,
        },
      });
    expect(lastCell(ran("ok"), NOW)).toEqual({
      main: "Today at 8:00 AM",
      sub: "Succeeded",
      tone: undefined,
    });
    expect(lastCell(ran("ok", true), NOW).sub).toBe("Succeeded · late");
    expect(lastCell(ran("failed"), NOW)).toMatchObject({
      sub: "Failed",
      tone: "bad",
    });
  });
});

describe("filterActions", () => {
  const list = [
    action({ id: "a-1", name: "Alpha" }),
    action({ id: "b-2", name: "Beta", state: "missed" }),
    action({
      id: "c-3",
      name: "Gamma",
      task: "Count the stars",
      state: "done",
    }),
  ];

  test("by state, and by text in the name, the id or the task", () => {
    expect(filterActions(list, "", "missed").map((a) => a.id)).toEqual(["b-2"]);
    expect(filterActions(list, "STARS", "all").map((a) => a.id)).toEqual([
      "c-3",
    ]);
    expect(filterActions(list, "b-2", "all").map((a) => a.id)).toEqual(["b-2"]);
    expect(filterActions(list, "", "all")).toHaveLength(3);
    expect(filterActions(list, "nothing like this", "all")).toEqual([]);
  });
});

describe("the summary", () => {
  test("counts what is active, running, waiting and missed; a finished one-shot is not active", () => {
    const s = summarize([
      action({ id: "a" }),
      action({ id: "b", state: "cooking", running: true }),
      action({ id: "c", state: "missed" }),
      action({ id: "d", state: "done", nextDeliverAt: null }),
    ]);
    expect(s).toMatchObject({ active: 3, running: 1, waiting: 1, missed: 1 });
  });

  test("the next run is the soonest waiting one; a missed or running action is not 'next'", () => {
    const s = summarize([
      action({ id: "late", nextDeliverAt: local(at(3, 8)) }),
      action({ id: "soon", nextDeliverAt: local(at(1, 8)) }),
      action({
        id: "missed",
        state: "missed",
        nextDeliverAt: local(at(-1, 8)),
      }),
    ]);
    expect(s.next?.action.id).toBe("soon");
  });

  test("the last run is the most recent delivery, and says how it went", () => {
    const run = (day: number, status: "ok" | "failed", late = false) => ({
      status,
      file: "f.md",
      deliverAt: local(at(day, 8)),
      deliveredAt: local(at(day, 8)),
      late,
    });
    const s = summarize([
      action({ id: "old", lastRun: run(-5, "ok") }),
      action({ id: "new", lastRun: run(-1, "failed", true) }),
      action({ id: "never" }),
    ]);
    expect(s.last).toMatchObject({ ok: false, late: true });
    expect(s.last?.action.id).toBe("new");
  });

  test("an empty list has no next and no last run", () => {
    expect(summarize([])).toEqual({
      active: 0,
      running: 0,
      waiting: 0,
      missed: 0,
    });
  });
});
