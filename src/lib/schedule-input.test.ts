import { describe, expect, test } from "bun:test";
import { parseCreate, parsePatch, ScheduleInputError } from "./schedule-input";

const valid = {
  instructions: "Be brief.",
  task: "Summarize.",
  scheduled_action: {
    id: "brief",
    name: "Brief",
    timeToDeliver: "01:07:00",
    meridiem: "AM",
  },
};

describe("parseCreate", () => {
  test("accepts the SDK's input shape", () => {
    expect(parseCreate(valid).scheduled_action.id).toBe("brief");
    expect(
      parseCreate({
        ...valid,
        tools: ["get_datetime"],
        timeoutMs: 60_000,
        role: "Analyst",
        scheduled_action: {
          ...valid.scheduled_action,
          startCookingInAdvance: "00:00:30",
          repeatEvery: "01:00:00",
          retries: 2,
          onMissed: "skip",
        },
      }).tools,
    ).toEqual(["get_datetime"]);
  });

  test.each([
    ["an unknown field", { ...valid, secret: 1 }, "Unknown field: secret."],
    [
      "an unknown schedule field",
      { ...valid, scheduled_action: { ...valid.scheduled_action, evil: 1 } },
      "Unknown field: evil.",
    ],
    ["a missing task", { ...valid, task: undefined }, "task: is required"],
    [
      "an empty system prompt",
      { ...valid, instructions: "   " },
      "instructions:",
    ],
    [
      "a bad time",
      {
        ...valid,
        scheduled_action: { ...valid.scheduled_action, timeToDeliver: "7:00" },
      },
      "scheduled_action.timeToDeliver: must look like DD:HH:MM",
    ],
    [
      "a bad meridiem",
      {
        ...valid,
        scheduled_action: { ...valid.scheduled_action, meridiem: "noon" },
      },
      "scheduled_action.meridiem",
    ],
    [
      "too many retries",
      {
        ...valid,
        scheduled_action: { ...valid.scheduled_action, retries: 11 },
      },
      "scheduled_action.retries",
    ],
    ["a zero time limit", { ...valid, timeoutMs: 0 }, "timeoutMs"],
    [
      "a name over 120 characters",
      {
        ...valid,
        scheduled_action: { ...valid.scheduled_action, name: "x".repeat(121) },
      },
      "scheduled_action.name",
    ],
    ["not an object", "hello", ""],
    ["null", null, ""],
  ])("refuses %s", (_label, body, message) => {
    expect(() => parseCreate(body)).toThrow(ScheduleInputError);
    expect(() => parseCreate(body)).toThrow(message);
  });
});

describe("parsePatch", () => {
  test("accepts only the fields that change", () => {
    expect(parsePatch({ task: "New task." })).toEqual({ task: "New task." });
    expect(
      parsePatch({
        scheduled_action: { timeToDeliver: "01:09:00", meridiem: "PM" },
      }).scheduled_action?.meridiem,
    ).toBe("PM");
  });

  test("an empty patch, or one with an empty schedule part, is nothing to change", () => {
    expect(() => parsePatch({})).toThrow("Nothing to change.");
    expect(() => parsePatch({ scheduled_action: {} })).toThrow(
      "Nothing to change.",
    );
  });

  test("the id cannot be changed, and unknown fields are refused", () => {
    expect(() => parsePatch({ scheduled_action: { id: "other" } })).toThrow(
      "Unknown field: id.",
    );
    expect(() => parsePatch({ agent: "x" })).toThrow("Unknown field: agent.");
  });
});
