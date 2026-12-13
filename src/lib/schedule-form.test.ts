import { describe, expect, test } from "bun:test";
import type { ScheduledAction } from "./schedule";
import {
  actionSchedule,
  autoName,
  blankForm,
  buildCreate,
  buildPatch,
  cannotRemove,
  DEFAULT_SYSTEM_PROMPT,
  deliverySpec,
  formFromAction,
  formFromTemplate,
  formsEqual,
  frequencyOf,
  friendlyWhen,
  localParts,
  nextWeekdayDate,
  parseSpan,
  repeatLabel,
  scheduleSentence,
  slugify,
  spanString,
  TEMPLATES,
  templateWhen,
  untilLabel,
  validateForm,
  weekdayOf,
  whenLabel,
  withFrequency,
} from "./schedule-form";

// Friday 11 December 2026, 10:30 local
const NOW = new Date(2026, 11, 11, 10, 30, 0);

const action = (over: Partial<ScheduledAction> = {}): ScheduledAction => ({
  id: "daily-brief-ab12cd",
  name: "Daily brief",
  agent: "scheduler-host",
  instructions: "You write a short brief.",
  task: "Summarize the news.",
  tools: ["get_datetime"],
  schedule: {
    timeToDeliver: "01:07:00",
    meridiem: "AM",
    startCookingInAdvance: "00:00:30",
    repeatEvery: "01:00:00",
  },
  state: "waiting",
  nextCookAt: "2026-12-12T06:30:00",
  nextDeliverAt: "2026-12-12T07:00:00",
  createdAt: "2026-12-11T09:00:00",
  running: false,
  ...over,
});

describe("deliverySpec: a date and time as the SDK's DD:HH:MM and 12-hour clock", () => {
  test("counts calendar days from today and uses AM / PM", () => {
    expect(deliverySpec("2026-12-11", "15:45", NOW)).toEqual({
      timeToDeliver: "00:03:45",
      meridiem: "PM",
    });
    expect(deliverySpec("2026-12-12", "07:00", NOW)).toEqual({
      timeToDeliver: "01:07:00",
      meridiem: "AM",
    });
  });

  test("midnight is 12 AM and noon is 12 PM, never 00 or 24", () => {
    expect(deliverySpec("2026-12-12", "00:05", NOW)).toEqual({
      timeToDeliver: "01:12:05",
      meridiem: "AM",
    });
    expect(deliverySpec("2026-12-12", "12:00", NOW)).toEqual({
      timeToDeliver: "01:12:00",
      meridiem: "PM",
    });
    expect(deliverySpec("2026-12-12", "12:59", NOW)).toEqual({
      timeToDeliver: "01:12:59",
      meridiem: "PM",
    });
    expect(deliverySpec("2026-12-12", "23:59", NOW)).toEqual({
      timeToDeliver: "01:11:59",
      meridiem: "PM",
    });
  });

  test("days cross month and year ends", () => {
    expect(deliverySpec("2027-01-02", "08:00", NOW)?.timeToDeliver).toBe(
      "22:08:00",
    );
    expect(deliverySpec("2027-12-11", "08:00", NOW)?.timeToDeliver).toBe(
      "365:08:00",
    );
  });

  test("a date before today, or one that does not exist, has no spec", () => {
    expect(deliverySpec("2026-12-10", "08:00", NOW)).toBeUndefined();
    expect(deliverySpec("2027-02-31", "08:00", NOW)).toBeUndefined();
    expect(deliverySpec("2026-12-12", "25:00", NOW)).toBeUndefined();
    expect(deliverySpec("12/12/2026", "08:00", NOW)).toBeUndefined();
  });
});

describe("a form that was not changed", () => {
  test("is equal to the one it opened with, and its patch is empty (the delivery time is NOT re-sent)", () => {
    const a = action();
    const base = formFromAction(a, NOW);
    const form = formFromAction(a, NOW);
    expect(formsEqual(base, form)).toBe(true);
    expect(buildPatch(base, form, NOW)).toEqual({ patch: {}, changed: [] });
  });

  test("a finished one-shot (no next delivery) opens at tomorrow 08:00", () => {
    const done = action({
      state: "done",
      nextDeliverAt: null,
      nextCookAt: null,
      schedule: {
        timeToDeliver: "00:07:00",
        meridiem: "AM",
        startCookingInAdvance: "00:00:10",
      },
    });
    const form = formFromAction(done, NOW);
    expect([form.deliverDate, form.deliverTime]).toEqual([
      "2026-12-12",
      "08:00",
    ]);
    expect(form.repeat).toBe(false);
  });
});

describe("buildPatch sends only what changed", () => {
  test("changing the time sends the delivery, and nothing else", () => {
    const base = formFromAction(action(), NOW);
    const { patch, changed } = buildPatch(
      base,
      { ...base, deliverTime: "09:15" },
      NOW,
    );
    expect(patch).toEqual({
      scheduled_action: { timeToDeliver: "01:09:15", meridiem: "AM" },
    });
    expect(changed).toEqual(["delivery time"]);
  });

  test("changing the system prompt and task sends those, trimmed", () => {
    const base = formFromAction(action(), NOW);
    const { patch, changed } = buildPatch(
      base,
      { ...base, instructions: "  Be brief.  ", task: "Do it." },
      NOW,
    );
    expect(patch).toEqual({ instructions: "Be brief.", task: "Do it." });
    expect(changed).toEqual(["system prompt", "task"]);
  });

  test("tools in a different order are not a change; other tools are", () => {
    const base = formFromAction(action({ tools: ["a", "b"] }), NOW);
    expect(
      buildPatch(base, { ...base, tools: ["b", "a"] }, NOW).changed,
    ).toEqual([]);
    expect(buildPatch(base, { ...base, tools: ["a"] }, NOW).patch).toEqual({
      tools: ["a"],
    });
  });

  test("lead, repeat gap, retries, limit and if-missed are sent when they change", () => {
    const base = formFromAction(action(), NOW);
    const form = {
      ...base,
      lead: { days: 0, hours: 1, minutes: 0 },
      every: { days: 7, hours: 0, minutes: 0 },
      retries: 2,
      limitMinutes: "5",
      onMissed: "run" as const,
    };
    const { patch } = buildPatch(base, form, NOW);
    expect(patch.timeoutMs).toBe(300_000);
    expect(patch.scheduled_action).toEqual({
      startCookingInAdvance: "00:01:00",
      repeatEvery: "07:00:00",
      retries: 2,
      onMissed: "run",
    });
  });

  test("an invalid delivery (in the past) is not sent", () => {
    const base = formFromAction(action(), NOW);
    expect(
      buildPatch(base, { ...base, deliverDate: "2026-12-01" }, NOW).patch,
    ).toEqual({});
  });

  test("whitespace-only edits match buildPatch and count as equal in formsEqual", () => {
    const base = formFromAction(action(), NOW);
    const padded = {
      ...base,
      name: `  ${base.name}  `,
      task: `${base.task}\n`,
      limitMinutes: ` ${base.limitMinutes} `,
    };
    expect(formsEqual(base, padded)).toBe(true);
    expect(buildPatch(base, padded, NOW).changed).toEqual([]);
  });
});

describe("validateForm", () => {
  const create = { kind: "create" } as const;

  test("a good new form has no problems", () => {
    const form = {
      ...blankForm(NOW),
      name: "Brief",
      instructions: "Be brief.",
      task: "Summarize.",
    };
    expect(validateForm(form, create, NOW)).toEqual({});
  });

  test("a new action needs only a task: the name and the system prompt are made for it", () => {
    expect(Object.keys(validateForm(blankForm(NOW), create, NOW))).toEqual([
      "task",
    ]);
  });

  test("an existing action cannot lose its name, system prompt or task", () => {
    const a = action();
    const base = formFromAction(a, NOW);
    const bad = validateForm(
      { ...base, name: " ", instructions: "", task: "" },
      { kind: "edit", original: a, base },
      NOW,
    );
    expect(Object.keys(bad).sort()).toEqual(["instructions", "name", "task"]);
  });

  test("a delivery in the past is refused for a new action", () => {
    const form = {
      ...blankForm(NOW),
      name: "x",
      instructions: "x",
      task: "x",
      deliverDate: "2026-12-11",
      deliverTime: "10:00",
    };
    expect(validateForm(form, create, NOW).deliver).toBe(
      "That time is already past.",
    );
  });

  test("a lead time as long as the repeat gap is refused", () => {
    const form = {
      ...blankForm(NOW),
      name: "x",
      instructions: "x",
      task: "x",
      repeat: true,
      every: { days: 0, hours: 1, minutes: 0 },
      lead: { days: 0, hours: 1, minutes: 0 },
    };
    expect(validateForm(form, create, NOW).lead).toBe(
      "The lead time must be shorter than the repeat gap.",
    );
  });

  test("hours above 23 and minutes above 59 are refused", () => {
    const base = { ...blankForm(NOW), name: "x", instructions: "x", task: "x" };
    expect(
      validateForm(
        { ...base, lead: { days: 0, hours: 24, minutes: 0 } },
        create,
        NOW,
      ).lead,
    ).toBe("Hours go from 0 to 23.");
    expect(
      validateForm(
        { ...base, lead: { days: 0, hours: 0, minutes: 60 } },
        create,
        NOW,
      ).lead,
    ).toBe("Minutes go from 0 to 59.");
  });

  test("an unchanged delivery of an existing action is not re-checked against the clock", () => {
    const a = action({ nextDeliverAt: "2026-12-11T10:00:00" }); // already due; the SDK is about to run it
    const base = formFromAction(a, NOW);
    expect(
      validateForm(base, { kind: "edit", original: a, base }, NOW).deliver,
    ).toBeUndefined();
  });

  test("a repeat, a time limit and an if-missed choice cannot be removed once set", () => {
    const a = action({
      timeoutMs: 60_000,
      schedule: { ...action().schedule, onMissed: "skip" },
    });
    const base = formFromAction(a, NOW);
    const form = {
      ...base,
      repeat: false,
      limitMinutes: "",
      onMissed: "ask" as const,
    };
    expect(cannotRemove(a, form)).toEqual({
      repeat: true,
      limit: true,
      onMissed: true,
    });
    const bad = validateForm(form, { kind: "edit", original: a, base }, NOW);
    expect(Object.keys(bad).sort()).toEqual(["every", "limit", "onMissed"]);
  });

  test("retries must be a whole number from 0 to 10; a limit must be positive", () => {
    const base = { ...blankForm(NOW), name: "x", instructions: "x", task: "x" };
    expect(
      validateForm({ ...base, retries: 11 }, create, NOW).retries,
    ).toBeDefined();
    expect(
      validateForm({ ...base, retries: 1.5 }, create, NOW).retries,
    ).toBeDefined();
    expect(
      validateForm({ ...base, limitMinutes: "-3" }, create, NOW).limit,
    ).toBeDefined();
    expect(
      validateForm({ ...base, limitMinutes: "abc" }, create, NOW).limit,
    ).toBeDefined();
    expect(
      validateForm({ ...base, retries: 3, limitMinutes: "2.5" }, create, NOW),
    ).toEqual({});
  });
});

describe("buildCreate", () => {
  test("turns the form into the SDK's input, leaving out what is not set", () => {
    const form = {
      ...blankForm(NOW),
      name: "Daily AI brief",
      instructions: " Be brief. ",
      task: " Summarize. ",
      tools: ["get_datetime"],
    };
    expect(buildCreate(form, NOW)).toEqual({
      instructions: "Be brief.",
      task: "Summarize.",
      tools: ["get_datetime"],
      scheduled_action: {
        id: "daily-ai-brief",
        name: "Daily AI brief",
        timeToDeliver: "01:08:00",
        meridiem: "AM",
        startCookingInAdvance: "00:00:10",
      },
    });
  });

  test("includes the repeat, retries, limit and if-missed when set", () => {
    const form = {
      ...blankForm(NOW),
      name: "x",
      instructions: "x",
      task: "x",
      repeat: true,
      every: { days: 7, hours: 0, minutes: 0 },
      retries: 2,
      limitMinutes: "10",
      onMissed: "skip" as const,
      role: " Analyst ",
    };
    const input = buildCreate(form, NOW);
    expect(input?.role).toBe("Analyst");
    expect(input?.timeoutMs).toBe(600_000);
    expect(input?.scheduled_action).toMatchObject({
      repeatEvery: "07:00:00",
      retries: 2,
      onMissed: "skip",
    });
  });
});

describe("labels", () => {
  test("slugify makes a kebab-case id of at most 48 characters", () => {
    expect(slugify("Daily AI Brief")).toBe("daily-ai-brief");
    expect(slugify("  Café — résumé!! ")).toBe("cafe-resume");
    expect(slugify("???")).toBe("action");
    expect(slugify("a".repeat(80)).length).toBe(48);
  });

  test("spans parse and print as DD:HH:MM", () => {
    expect(parseSpan("01:02:03", { days: 0, hours: 0, minutes: 0 })).toEqual({
      days: 1,
      hours: 2,
      minutes: 3,
    });
    expect(parseSpan("nope", { days: 9, hours: 9, minutes: 9 })).toEqual({
      days: 9,
      hours: 9,
      minutes: 9,
    });
    expect(spanString({ days: 1, hours: 0, minutes: 5 })).toBe("01:00:05");
  });

  test("repeat gaps read as words", () => {
    expect(repeatLabel(undefined)).toBe("runs once");
    expect(repeatLabel("01:00:00")).toBe("every day");
    expect(repeatLabel("07:00:00")).toBe("every 7 days");
    expect(repeatLabel("00:12:00")).toBe("every 12 hours");
    expect(repeatLabel("02:03:00")).toBe("every 2 days 3 hours");
  });

  test("how far away a moment is", () => {
    expect(untilLabel(-5)).toBe("now");
    expect(untilLabel(20_000)).toBe("in under a minute");
    expect(untilLabel(45 * 60_000)).toBe("in 45 min");
    expect(untilLabel((15 * 60 + 30) * 60_000)).toBe("in 15 h 30 min");
    expect(untilLabel((2 * 1440 + 3 * 60 + 20) * 60_000)).toBe("in 2 d 3 h");
  });

  test("local clock strings", () => {
    expect(localParts("2026-12-12T07:00:00")).toEqual({
      date: "2026-12-12",
      time: "07:00",
    });
    expect(localParts(null)).toBeUndefined();
    expect(whenLabel("2026-12-12T07:00:00")).toBe("Dec 12, 7:00 AM");
    expect(whenLabel(null)).toBe("–");
  });
});

describe("buildCreate fills in what the user left out", () => {
  test("with only a task: the name comes from it, the system prompt is the default", () => {
    const input = buildCreate(
      {
        ...blankForm(NOW),
        task: "summarize the AI news in five bullets, every time.",
      },
      NOW,
    );
    expect(input?.instructions).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(input?.scheduled_action.name).toBe("Summarize the AI news");
    expect(input?.scheduled_action.id).toBe("summarize-the-ai-news");
  });

  test("what the user wrote wins", () => {
    const input = buildCreate(
      { ...blankForm(NOW), task: "t", name: "Mine", instructions: "Be mine." },
      NOW,
    );
    expect(input?.instructions).toBe("Be mine.");
    expect(input?.scheduled_action).toMatchObject({ name: "Mine", id: "mine" });
  });

  test("autoName: first words, tidy end, never empty or long", () => {
    expect(autoName("  write   a haiku about rain.  ")).toBe(
      "Write a haiku about rain",
    );
    expect(autoName("write a haiku about the first rain of the season")).toBe(
      "Write a haiku",
    );
    expect(autoName("the")).toBe("The");
    expect(autoName("")).toBe("Scheduled task");
    expect(autoName("x".repeat(100)).length).toBeLessThanOrEqual(48);
  });
});

describe("frequency", () => {
  test("once, every day, every week or a gap of its own", () => {
    const base = blankForm(NOW);
    expect(frequencyOf(base)).toBe("once");
    expect(frequencyOf(withFrequency(base, "daily"))).toBe("daily");
    expect(frequencyOf(withFrequency(base, "weekly"))).toBe("weekly");
    expect(
      frequencyOf({
        ...base,
        repeat: true,
        every: { days: 2, hours: 3, minutes: 0 },
      }),
    ).toBe("custom");
  });

  test("choosing custom keeps the gap it had; once turns the repeat off and keeps the rest", () => {
    const weekly = withFrequency(blankForm(NOW), "weekly");
    expect(withFrequency(weekly, "custom").every).toEqual({
      days: 7,
      hours: 0,
      minutes: 0,
    });
    const once = withFrequency(weekly, "once");
    expect(once.repeat).toBe(false);
    expect(once.deliverTime).toBe(weekly.deliverTime);
  });

  test("the next weekday date is still ahead: today only while the time has not passed", () => {
    // NOW is Friday 11 Dec 2026, 10:30
    expect(nextWeekdayDate(NOW, 5, "11:00")).toBe("2026-12-11");
    expect(nextWeekdayDate(NOW, 5, "10:00")).toBe("2026-12-18");
    expect(nextWeekdayDate(NOW, 1, "09:00")).toBe("2026-12-14");
    expect(weekdayOf("2026-12-14")).toBe(1);
    expect(weekdayOf("nope")).toBeUndefined();
  });
});

describe("plain words", () => {
  test("a moment with today, tomorrow or the date", () => {
    expect(friendlyWhen("2026-12-11T17:30:00", NOW)).toBe("Today at 5:30 PM");
    expect(friendlyWhen("2026-12-12T08:00:00", NOW)).toBe(
      "Tomorrow at 8:00 AM",
    );
    expect(friendlyWhen("2026-12-14T09:00:00", NOW)).toBe(
      "Mon, Dec 14 at 9:00 AM",
    );
    expect(friendlyWhen("2027-01-04T09:00:00", NOW)).toContain("2027");
    expect(friendlyWhen(null, NOW)).toBe("–");
    // in the middle of a line: the day word is lowercase, but "AM" and weekday names keep their case
    expect(friendlyWhen("2026-12-12T08:00:00", NOW, { inSentence: true })).toBe(
      "tomorrow at 8:00 AM",
    );
    expect(friendlyWhen("2026-12-14T09:00:00", NOW, { inSentence: true })).toBe(
      "Mon, Dec 14 at 9:00 AM",
    );
  });

  test("what a form says as a sentence", () => {
    const base = {
      ...blankForm(NOW),
      deliverDate: "2026-12-12",
      deliverTime: "08:00",
    };
    expect(scheduleSentence(withFrequency(base, "daily"), NOW)).toBe(
      "Every day at 8:00 AM, starting tomorrow",
    );
    expect(scheduleSentence(base, NOW)).toBe("Once, tomorrow at 8:00 AM");
    expect(
      scheduleSentence(
        withFrequency(
          { ...base, deliverDate: "2026-12-14", deliverTime: "09:00" },
          "weekly",
        ),
        NOW,
      ),
    ).toBe("Every Monday at 9:00 AM, starting Mon, Dec 14");
    expect(
      scheduleSentence(
        {
          ...withFrequency(base, "custom"),
          every: { days: 2, hours: 0, minutes: 0 },
        },
        NOW,
      ),
    ).toBe("Every 2 days at 8:00 AM, starting tomorrow");
  });

  test("what a stored action says in one line", () => {
    expect(actionSchedule(action(), NOW)).toBe("Every day at 7:00 AM");
    expect(
      actionSchedule(
        action({
          schedule: { ...action().schedule, repeatEvery: "07:00:00" },
          nextDeliverAt: "2026-12-14T09:00:00",
        }),
        NOW,
      ),
    ).toBe("Every Monday at 9:00 AM");
    expect(
      actionSchedule(
        action({ schedule: { ...action().schedule, repeatEvery: undefined } }),
        NOW,
      ),
    ).toBe("Once, tomorrow at 7:00 AM");
    expect(
      actionSchedule(
        action({
          state: "done",
          nextDeliverAt: null,
          schedule: { ...action().schedule, repeatEvery: undefined },
          lastRun: {
            status: "ok",
            file: "x/y.md",
            deliverAt: "2026-12-10T08:00:00",
            deliveredAt: "2026-12-10T08:00:00",
            late: false,
          },
        }),
        NOW,
      ),
    ).toBe("Once, yesterday at 8:00 AM");
  });
});

describe("templates", () => {
  test("every template makes a form that is ready to schedule", () => {
    for (const template of TEMPLATES) {
      const form = formFromTemplate(template, NOW);
      expect(validateForm(form, { kind: "create" }, NOW)).toEqual({});
      expect(buildCreate(form, NOW)).toBeDefined();
      expect(frequencyOf(form)).toBe(template.frequency);
    }
  });

  test("a weekly one starts on its weekday; a daily one today if its time is still ahead, otherwise tomorrow", () => {
    const plan = TEMPLATES.find((t) => t.id === "week-plan");
    const word = TEMPLATES.find((t) => t.id === "word");
    const evening = TEMPLATES.find((t) => t.id === "reflect");
    if (!plan || !word || !evening) throw new Error("template missing");
    expect(formFromTemplate(plan, NOW).deliverDate).toBe("2026-12-14");
    expect(formFromTemplate(word, NOW).deliverDate).toBe("2026-12-12"); // 07:30 has passed at 10:30
    expect(formFromTemplate(evening, NOW).deliverDate).toBe("2026-12-11"); // 21:00 is still ahead
  });
});

describe("templateWhen: when an idea would run, in words", () => {
  const by = (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t) throw new Error(`no template ${id}`);
    return templateWhen(t);
  };

  test("every day, every week, and a twelve-hour clock", () => {
    expect(by("quote")).toBe("Every day at 8:00 AM");
    expect(by("week-plan")).toBe("Every Monday at 9:00 AM");
    expect(by("reflect")).toBe("Every day at 9:00 PM");
    expect(by("word")).toBe("Every day at 7:30 AM");
  });

  test("a one-off, noon and midnight read right", () => {
    const base = TEMPLATES[0];
    if (!base) throw new Error("no templates");
    expect(templateWhen({ ...base, frequency: "once", time: "12:00" })).toBe(
      "Once, at 12:00 PM",
    );
    expect(templateWhen({ ...base, frequency: "daily", time: "00:05" })).toBe(
      "Every day at 12:05 AM",
    );
    expect(
      templateWhen({ ...base, frequency: "weekly", weekday: 0, time: "18:45" }),
    ).toBe("Every Sunday at 6:45 PM");
  });
});
