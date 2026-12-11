import { describe, expect, test } from "bun:test";
import {
  type Delivery,
  describeDelivery,
  dropPill,
  MAX_PILLS,
  parseDelivery,
  parseScheduleEvent,
  pillHref,
  pushPill,
} from "./deliveries";

const delivery = (over: Partial<Delivery> = {}): Delivery => ({
  id: "brief-ab12cd",
  name: "Daily brief",
  status: "ok",
  late: false,
  ...over,
});

describe("parseDelivery: the SDK's event data", () => {
  test("keeps what a pill needs and leaves the file path out", () => {
    const data = {
      id: "brief-ab12cd",
      name: "Daily brief",
      status: "ok",
      file: "/home/me/.agent-accel/scheduled/brief-ab12cd/11-december-2026.md",
      readyAt: "x",
      deliverAt: "y",
      late: true,
    };
    expect(parseDelivery(data)).toEqual({
      id: "brief-ab12cd",
      name: "Daily brief",
      status: "ok",
      late: true,
    });
  });

  test("anything that is not 'ok' counts as failed; late is only ever true or false", () => {
    expect(
      parseDelivery({ id: "a", name: "A", status: "failed" })?.status,
    ).toBe("failed");
    expect(parseDelivery({ id: "a", name: "A", status: "weird" })?.status).toBe(
      "failed",
    );
    expect(
      parseDelivery({ id: "a", name: "A", status: "ok", late: "yes" })?.late,
    ).toBe(false);
  });

  test.each([
    [null],
    ["text"],
    [{}],
    [{ id: "", name: "x" }],
    [{ id: "a" }],
    [{ id: 3, name: "x" }],
  ])("refuses %j", (raw) => {
    expect(parseDelivery(raw)).toBeUndefined();
  });
});

describe("parseScheduleEvent: one line of the live channel", () => {
  test("ready, changed and delivered", () => {
    expect(parseScheduleEvent('{"t":"ready"}')).toEqual({ t: "ready" });
    expect(parseScheduleEvent('{"t":"changed"}')).toEqual({ t: "changed" });
    expect(
      parseScheduleEvent(
        '{"t":"delivered","id":"a-1","name":"A","status":"ok","late":false}',
      ),
    ).toEqual({
      t: "delivered",
      id: "a-1",
      name: "A",
      status: "ok",
      late: false,
    });
  });

  test("anything else is ignored", () => {
    for (const text of [
      "",
      "nope",
      "[]",
      "null",
      '{"t":"other"}',
      '{"t":"delivered"}',
      '{"t":"delivered","id":"a"}',
    ])
      expect(parseScheduleEvent(text)).toBeUndefined();
  });
});

describe("describeDelivery", () => {
  test("a good result, a late one and a failed run each say so", () => {
    expect(describeDelivery(delivery())).toEqual({
      tone: "ok",
      title: "Daily brief",
      subtitle: "Delivered",
    });
    expect(describeDelivery(delivery({ late: true }))).toMatchObject({
      tone: "late",
      subtitle: "Delivered late",
    });
    expect(describeDelivery(delivery({ status: "failed" }))).toMatchObject({
      tone: "failed",
      subtitle: "Failed",
    });
  });

  test("a failed run that was also late is a failure first; an empty name has a fallback", () => {
    expect(
      describeDelivery(delivery({ status: "failed", late: true })).tone,
    ).toBe("failed");
    expect(describeDelivery(delivery({ name: "  " })).title).toBe(
      "Scheduled action",
    );
  });
});

describe("stacking pills", () => {
  test("the newest is on top", () => {
    const pills = pushPill(
      pushPill([], delivery({ id: "a" }), 1),
      delivery({ id: "b" }),
      2,
    );
    expect(pills.map((p) => p.id)).toEqual(["b", "a"]);
  });

  test("the same action delivered again replaces its pill and gets a new key", () => {
    const pills = pushPill(
      pushPill(
        pushPill([], delivery({ id: "a" }), 1),
        delivery({ id: "b" }),
        2,
      ),
      delivery({ id: "a", late: true }),
      3,
    );
    expect(pills.map((p) => `${p.id}:${p.key}`)).toEqual(["a:3", "b:2"]);
    expect(pills[0]?.late).toBe(true);
  });

  test("no more than the maximum are shown: the oldest go", () => {
    let pills = [] as ReturnType<typeof pushPill>;
    for (let i = 1; i <= MAX_PILLS + 2; i++)
      pills = pushPill(pills, delivery({ id: `a${i}` }), i);
    expect(pills).toHaveLength(MAX_PILLS);
    expect(pills[0]?.id).toBe(`a${MAX_PILLS + 2}`);
    expect(pills.some((p) => p.id === "a1")).toBe(false);
  });

  test("a pill is dropped by key, others stay", () => {
    const pills = pushPill(
      pushPill([], delivery({ id: "a" }), 1),
      delivery({ id: "b" }),
      2,
    );
    expect(dropPill(pills, 1).map((p) => p.id)).toEqual(["b"]);
    expect(dropPill(pills, 99)).toHaveLength(2);
  });

  test("clicking goes to the action's page, with the id made safe for an address", () => {
    expect(pillHref({ id: "brief-ab12cd" })).toBe("/schedule?id=brief-ab12cd");
    expect(pillHref({ id: "a b&c" })).toBe("/schedule?id=a%20b%26c");
  });
});
