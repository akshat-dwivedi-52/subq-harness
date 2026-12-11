import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fauxProvider, setConfigs } from "agent-accelerator";
import type { Delivery } from "@/lib/deliveries";
import type { ScheduledInput } from "@/lib/schedule";
import { ScheduleService } from "./schedule";
import { parseRun } from "./scheduled-runs";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

// A temp folder per test, never the app's `.agent-accel`.
const homes: string[] = [];
const services: ScheduleService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.close();
  for (const h of homes.splice(0))
    fs.rmSync(h, { recursive: true, force: true });
});

function make(steps: Parameters<typeof fauxProvider>[0] = ["The brief."]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-schedule-"));
  homes.push(home);
  const faux = fauxProvider(steps);
  const service = new ScheduleService({
    home,
    model: faux.config.model,
    agent: {
      apiKey: faux.config.apiKey,
      baseUrl: faux.config.baseUrl,
      fetch: faux.config.fetch,
    },
  });
  services.push(service);
  return { service, home, faux };
}

// A one-shot due late today (always in the future unless the test runs in the last minute of the day), as the page and the tool send it.
const input = (
  over: Partial<ScheduledInput["scheduled_action"]> = {},
): ScheduledInput => ({
  instructions: "You write a one-line brief.",
  task: "Write the brief.",
  tools: ["get_datetime"],
  scheduled_action: {
    id: "brief",
    name: "Brief",
    timeToDeliver: "01:07:00",
    meridiem: "AM",
    startCookingInAdvance: "00:00:10",
    ...over,
  },
});

describe("ScheduleService: the actions", () => {
  test("creates an action owned by the host, lists it and finds it by id", () => {
    const { service } = make();
    const created = service.create(input());
    expect(created.id).toMatch(/^brief-[a-z0-9]{6}$/);
    expect(created).toMatchObject({
      name: "Brief",
      state: "waiting",
      agent: "scheduler-host",
      running: false,
      tools: ["get_datetime"],
    });
    expect(service.list().map((a) => a.id)).toEqual([created.id]);
    expect(service.get(created.id)?.task).toBe("Write the brief.");
    expect(service.get("nope")).toBeUndefined();
  });

  test("lists the soonest delivery first", () => {
    const { service } = make();
    service.create(
      input({ id: "later", name: "Later", timeToDeliver: "03:07:00" }),
    );
    service.create(
      input({ id: "sooner", name: "Sooner", timeToDeliver: "01:07:00" }),
    );
    expect(service.list().map((a) => a.name)).toEqual(["Sooner", "Later"]);
  });

  test("updates only what the patch names, and refuses a bad patch with every problem", () => {
    const { service } = make();
    const { id } = service.create(input());
    const updated = service.update(id, {
      task: "A new task.",
      scheduled_action: { name: "Renamed" },
    });
    expect(updated).toMatchObject({
      task: "A new task.",
      name: "Renamed",
      instructions: "You write a one-line brief.",
    });
    expect(() => service.update(id, { tools: ["nope"] })).toThrow(/nope/);
    expect(() => service.update("missing-abc123", { task: "x" })).toThrow(
      'No scheduled action with id "missing-abc123".',
    );
  });

  test("moves the delivery time and the next cook time with it", () => {
    const { service } = make();
    const { id } = service.create(input());
    const moved = service.update(id, {
      scheduled_action: { timeToDeliver: "02:09:30", meridiem: "PM" },
    });
    expect(moved.nextDeliverAt?.endsWith("T21:30:00")).toBe(true);
    // the lead "00:00:10" is DD:HH:MM, so 10 minutes: the run starts at 21:20
    expect(moved.nextCookAt?.endsWith("T21:20:00")).toBe(true);
  });

  test("refuses a tool the pool does not have, a time in the past and a lead longer than the repeat gap", () => {
    const { service } = make();
    expect(() => service.create({ ...input(), tools: ["web_search"] })).toThrow(
      /web_search/,
    );
    expect(() =>
      service.create(input({ timeToDeliver: "00:12:00", meridiem: "AM" })),
    ).toThrow(/past/);
    expect(() =>
      service.create(
        input({ repeatEvery: "00:00:10", startCookingInAdvance: "00:00:10" }),
      ),
    ).toThrow(/shorter than repeatEvery/);
  });

  test("deletes an action; its past results are kept unless purge is asked for", async () => {
    const { service, home } = make();
    const { id } = service.create(input());
    expect(await service.delete(id)).toEqual({ ok: true });
    expect(service.get(id)).toBeUndefined();
    expect(await service.delete(id)).toEqual({
      ok: false,
      reason: "not_found",
    });

    const second = service.create(input({ id: "other", name: "Other" }));
    fs.writeFileSync(
      path.join(home, "scheduled", second.id, "01-january-2026.md"),
      "---\nstatus: ok\n---\n\nold result",
    );
    expect(await service.delete(second.id, { purge: true })).toEqual({
      ok: true,
    });
    expect(fs.existsSync(path.join(home, "scheduled", second.id))).toBe(false);
  });

  test("tells the page when anything changes, and stops when unsubscribed", () => {
    const { service } = make();
    let calls = 0;
    const stop = service.subscribe(() => calls++);
    const { id } = service.create(input());
    expect(calls).toBeGreaterThan(0);
    const afterCreate = calls;
    service.update(id, { task: "Again." });
    expect(calls).toBeGreaterThan(afterCreate);
    stop();
    const stopped = calls;
    service.update(id, { task: "And again." });
    expect(calls).toBe(stopped);
  });
});

describe("ScheduleService: tools for chats and for workers", () => {
  test("a chat gets the host's scheduled_actions and get_datetime tools", () => {
    const { service } = make();
    const tools = service.chatTools();
    expect(Object.keys(tools).sort()).toEqual([
      "get_datetime",
      "scheduled_actions",
    ]);
    expect(tools.scheduled_actions?.description).toContain("get_datetime");
    // the app's own notes are part of what the model reads
    expect(tools.scheduled_actions?.description).toContain("IN THIS APP");
    expect(tools.scheduled_actions?.description).toContain(
      "Scheduled page in the sidebar",
    );
  });

  test("an action made through the chat tool belongs to the host and shows on the page's list", async () => {
    const { service } = make();
    const tool = service.chatTools().scheduled_actions;
    if (!tool) throw new Error("no tool");
    const created = await tool.execute(
      {
        command: "create",
        instructions: "Be brief.",
        task: "Say hi.",
        scheduled_action: {
          name: "Hi",
          id: "hi",
          timeToDeliver: "01:08:00",
          meridiem: "AM",
          startCookingInAdvance: "00:00:10",
        },
      },
      {} as never,
    );
    expect(created).toMatchObject({ agent: "scheduler-host", name: "Hi" });
    expect(service.list().map((a) => a.name)).toEqual(["Hi"]);
  });

  test("the tool carries the SDK's manual and the app's list of mistakes (the real app once showed the model neither)", () => {
    const { service } = make();
    const description =
      service.chatTools().scheduled_actions?.description ?? "";
    expect(description).toContain("COMMANDS");
    expect(description).toContain("TIMING ADVICE");
    expect(description).toContain("MISTAKES THAT FAIL A CALL");
    expect(description).not.toContain("[Additional Context]");
    expect(description).not.toContain("{{");
  });

  // The calls the model really sent in the real app: no startCookingInAdvance (10 of 12 first tries), and 9 PM as "00:21:00".
  async function viaTool(args: Record<string, unknown>) {
    const { service } = make();
    const tool = service.chatTools().scheduled_actions;
    if (!tool) throw new Error("no tool");
    return { service, result: await tool.execute(args as never, {} as never) };
  }

  test("a create with no startCookingInAdvance is accepted, with the 10 minute default", async () => {
    const { result, service } = await viaTool({
      command: "create",
      instructions: "Be brief.",
      task: "Say hi.",
      scheduled_action: {
        name: "Hi",
        id: "hi",
        timeToDeliver: "01:08:00",
        meridiem: "AM",
        repeatEvery: "01:00:00",
        onMissed: "skip",
      },
    });
    expect(result).toMatchObject({
      name: "Hi",
      schedule: { startCookingInAdvance: "00:00:10", repeatEvery: "01:00:00" },
    });
    expect(service.list()).toHaveLength(1);
  });

  test("9 PM sent as 00:21:00 on the 12-hour clock is accepted as 9:00 PM", async () => {
    const { result } = await viaTool({
      command: "create",
      instructions: "Be brief.",
      task: "Say hi.",
      scheduled_action: {
        name: "Evening",
        id: "evening",
        timeToDeliver: "01:21:00",
        meridiem: "PM",
      },
    });
    expect(result).toMatchObject({
      schedule: { timeToDeliver: "01:09:00", meridiem: "PM" },
    });
    expect(
      (result as { nextDeliverAt: string }).nextDeliverAt.endsWith("T21:00:00"),
    ).toBe(true);
  });

  test("an action named by its slug (without the 6 random characters) is found", async () => {
    const { service } = make();
    const tool = service.chatTools().scheduled_actions;
    const created = service.create(input({ id: "quote", name: "Quote" }));
    const deleted = await tool?.execute(
      { command: "delete", id: "quote" } as never,
      {} as never,
    );
    expect(deleted).toEqual({ ok: true });
    expect(service.get(created.id)).toBeUndefined();
  });

  test("what really is wrong is still refused, with the SDK's own explanation", async () => {
    await expect(
      viaTool({
        command: "create",
        instructions: "x",
        task: "x",
        tools: ["web_search"],
        scheduled_action: {
          name: "N",
          id: "n",
          timeToDeliver: "01:08:00",
          meridiem: "AM",
        },
      }),
    ).rejects.toThrow(/web_search/);
  });

  test("the pool a worker may be given is listed with descriptions", () => {
    const { service } = make();
    expect(service.tools().map((t) => t.name)).toEqual(["get_datetime"]);
    expect(service.tools()[0]?.description.length).toBeGreaterThan(10);
  });
});

describe("ScheduleService: a run", () => {
  test("run now makes a worker answer, saves the result file, and the history reads it back", async () => {
    const { service, home } = make(["Brief: all quiet."]);
    const { id } = service.create(input());
    service.run(id);
    const deadline = Date.now() + 8000;
    while (!service.get(id)?.lastRun && Date.now() < deadline)
      await Bun.sleep(50);
    const action = service.get(id);
    expect(action?.lastRun?.status).toBe("ok");
    expect(action?.running).toBe(false);

    const runs = service.runs(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "ok", late: false });
    expect(runs[0]?.file).toMatch(/\.md$/);

    const detail = service.show(id, runs[0]?.file ?? "");
    expect(detail.body.trim()).toBe("Brief: all quiet.");
    expect(detail.header.status).toBe("ok");
    expect(detail.definition?.task).toBe("Write the brief.");
    // the file really is where the SDK writes it
    expect(
      fs.existsSync(path.join(home, "scheduled", id, runs[0]?.file ?? "x")),
    ).toBe(true);
  });

  test("a run that fails is recorded as failed, with the reason", async () => {
    const { service } = make([
      { error: { status: 400, message: "bad request" } },
    ]);
    const { id } = service.create(input());
    service.run(id);
    const deadline = Date.now() + 8000;
    while (!service.get(id)?.lastRun && Date.now() < deadline)
      await Bun.sleep(50);
    expect(service.get(id)?.lastRun?.status).toBe("failed");
    expect(service.runs(id)[0]).toMatchObject({ status: "failed" });
    expect(service.runs(id)[0]?.error).toBeTruthy();
  });

  test("reading a run refuses names that are not run files", () => {
    const { service } = make();
    const { id } = service.create(input());
    expect(() => service.show(id, "../../task.json")).toThrow(/not a run/);
    expect(() => service.show(id, "task.json")).toThrow(/not a run/);
    expect(() => service.show(id, "missing.md")).toThrow(/cannot be read/);
    expect(() => service.show("nope", "x.md")).toThrow(/No scheduled action/);
  });
});

describe("ScheduleService: deliveries", () => {
  async function delivered(steps: Parameters<typeof fauxProvider>[0]) {
    const { service } = make(steps);
    const seen: Delivery[] = [];
    service.onDelivered((d) => seen.push(d));
    const { id, name } = service.create(input());
    service.run(id);
    const deadline = Date.now() + 8000;
    while (seen.length === 0 && Date.now() < deadline) await Bun.sleep(50);
    return { seen, id, name, service };
  }

  test("a finished run announces its delivery: which action, that it went well, that it was on time", async () => {
    const { seen, id } = await delivered(["Done."]);
    expect(seen).toEqual([{ id, name: "Brief", status: "ok", late: false }]);
  });

  test("a failed run is announced too, as failed", async () => {
    const { seen } = await delivered([
      { error: { status: 400, message: "bad request" } },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: "failed", name: "Brief" });
  });

  test("the announcement carries no file path, and stops when unsubscribed", async () => {
    const { service, seen } = await delivered(["Done."]);
    expect(JSON.stringify(seen)).not.toContain("scheduled/");
    let later = 0;
    const stop = service.onDelivered(() => later++);
    stop();
    service.run(service.list()[0]?.id ?? "");
    await Bun.sleep(600);
    expect(later).toBe(0);
  });
});

describe("parseRun", () => {
  test("splits the header from the result", () => {
    expect(
      parseRun("---\nstatus: ok\ncostUsd: 0.001\n---\n\nHello\n\nWorld"),
    ).toEqual({
      header: { status: "ok", costUsd: "0.001" },
      body: "Hello\n\nWorld",
    });
    expect(parseRun("just text")).toBeUndefined();
  });
});
