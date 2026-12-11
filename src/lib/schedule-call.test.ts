import { describe, expect, test } from "bun:test";
import { defaultLead, tidyScheduleCall } from "./schedule-call";

const create = (
  sa: Record<string, unknown>,
  rest: Record<string, unknown> = {},
) => ({
  command: "create",
  instructions: "Be brief.",
  task: "Say hi.",
  scheduled_action: {
    name: "Daily hi",
    id: "daily-hi",
    timeToDeliver: "01:08:00",
    meridiem: "AM",
    ...sa,
  },
  ...rest,
});
const sa = (t: { args: Record<string, unknown> }) =>
  t.args.scheduled_action as Record<string, unknown>;

describe("the lead time the model keeps leaving out", () => {
  test("a create without one gets the SDK's default of 10 minutes", () => {
    const t = tidyScheduleCall(create({}), []);
    expect(sa(t).startCookingInAdvance).toBe("00:00:10");
    expect(t.fixes).toEqual(["startCookingInAdvance defaulted to 00:00:10"]);
  });

  test("one the model gave is never touched", () => {
    const t = tidyScheduleCall(
      create({ startCookingInAdvance: "00:01:30" }),
      [],
    );
    expect(sa(t).startCookingInAdvance).toBe("00:01:30");
    expect(t.fixes).toEqual([]);
  });

  test("an action that repeats more often than every 10 minutes gets half its gap, so the SDK's 'shorter than the gap' rule holds", () => {
    expect(defaultLead("00:00:06")).toBe("00:00:03");
    expect(defaultLead("00:00:10")).toBe("00:00:05");
    expect(defaultLead("00:00:02")).toBe("00:00:01");
    expect(defaultLead("00:00:11")).toBe("00:00:10");
    expect(defaultLead("01:00:00")).toBe("00:00:10");
    expect(defaultLead(undefined)).toBe("00:00:10");
    expect(defaultLead("nonsense")).toBe("00:00:10");
  });

  test("an update is not given a lead (only the fields the model names change)", () => {
    const t = tidyScheduleCall(
      {
        command: "update",
        id: "x-abc123",
        scheduled_action: { name: "New name" },
      },
      ["x-abc123"],
    );
    expect(sa(t).startCookingInAdvance).toBeUndefined();
  });
});

describe("a 24-hour time on the 12-hour clock", () => {
  test.each([
    ["00:21:00", "00:09:00"],
    ["01:13:30", "01:01:30"],
    ["00:23:59", "00:11:59"],
  ])("%s becomes %s PM", (from, to) => {
    const t = tidyScheduleCall(
      create({ timeToDeliver: from, meridiem: "AM" }),
      [],
    );
    expect(sa(t).timeToDeliver).toBe(to);
    expect(sa(t).meridiem).toBe("PM");
  });

  test("a time already on the 12-hour clock, or one with no reading, is left to the SDK", () => {
    for (const time of ["00:09:00", "00:12:00", "00:00:30", "7:00", "soon"]) {
      const t = tidyScheduleCall(
        create({ timeToDeliver: time, meridiem: "PM" }),
        [],
      );
      expect(sa(t).timeToDeliver).toBe(time);
      expect(sa(t).meridiem).toBe("PM");
    }
  });

  test("it applies to an update of the time too", () => {
    const t = tidyScheduleCall(
      {
        command: "update",
        id: "a-abc123",
        scheduled_action: { timeToDeliver: "00:20:00", meridiem: "AM" },
      },
      ["a-abc123"],
    );
    expect(sa(t)).toMatchObject({ timeToDeliver: "00:08:00", meridiem: "PM" });
  });
});

describe("the id", () => {
  test("a missing id is made from the name; one that is not kebab-case is made so", () => {
    expect(
      sa(
        tidyScheduleCall(
          create({ id: undefined, name: "Weekly AI Brief" }),
          [],
        ),
      ).id,
    ).toBe("weekly-ai-brief");
    expect(sa(tidyScheduleCall(create({ id: "Daily_Quote 2" }), [])).id).toBe(
      "daily-quote-2",
    );
    expect(
      sa(tidyScheduleCall(create({ id: "x".repeat(60) }), [])).id,
    ).toHaveLength(48);
  });

  test("a good id is left alone", () => {
    const t = tidyScheduleCall(create({ id: "daily-quote" }), []);
    expect(sa(t).id).toBe("daily-quote");
    expect(t.fixes.some((f) => f.startsWith("id"))).toBe(false);
  });

  test("the slug the model remembers is completed to the real id, but only when exactly one action matches", () => {
    const ids = ["daily-quote-ab12cd", "daily-brief-xy98zw"];
    expect(
      tidyScheduleCall({ command: "delete", id: "daily-quote" }, ids).args.id,
    ).toBe("daily-quote-ab12cd");
    expect(
      tidyScheduleCall({ command: "run_now", id: "daily-quote-ab12cd" }, ids)
        .args.id,
    ).toBe("daily-quote-ab12cd");
    expect(tidyScheduleCall({ command: "get", id: "daily" }, ids).args.id).toBe(
      "daily",
    ); // matches two? no: "daily-" prefix but tail is not 6 chars
    const two = ["quote-aaaaaa", "quote-bbbbbb"];
    expect(
      tidyScheduleCall({ command: "skip", id: "quote" }, two).args.id,
    ).toBe("quote");
    expect(
      tidyScheduleCall({ command: "get", id: "nothing" }, ids).args.id,
    ).toBe("nothing");
  });

  test("an id inside scheduled_action (update) is completed too", () => {
    const t = tidyScheduleCall(
      { command: "update", scheduled_action: { id: "daily-quote", name: "x" } },
      ["daily-quote-ab12cd"],
    );
    expect(sa(t).id).toBe("daily-quote-ab12cd");
  });
});

describe("what it leaves alone", () => {
  test("list, and calls with no scheduled_action, pass through untouched and the original is never mutated", () => {
    const list = { command: "list" };
    expect(tidyScheduleCall(list, []).args).toEqual({ command: "list" });
    const original = create({});
    const snapshot = JSON.stringify(original);
    tidyScheduleCall(original, []);
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  test("a tool the pool does not have, and a time in the past, are the SDK's to explain", () => {
    const t = tidyScheduleCall(create({}, { tools: ["web_search"] }), []);
    expect(t.args.tools).toEqual(["web_search"]);
    expect(
      sa(tidyScheduleCall(create({ timeToDeliver: "00:08:00" }), []))
        .timeToDeliver,
    ).toBe("00:08:00");
  });
});
