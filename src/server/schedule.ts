// Scheduled actions: work the Main Agent (or you, on the Scheduled page) sets up to run LATER, once or on repeat. Each run is a helper that starts blank, does its task and saves its
// answer to a file; it never replies in a chat.
//
// The SDK runs an action through a live Agent of the name stored in the action, and forgets an Agent when it is closed. A chat's agent is closed after 30 idle minutes (and
// every chat is its own agent), so chats cannot own actions: they would stop running with the chat. Instead ONE long-lived agent, the scheduler host, owns every action. It is
// never asked anything itself. Chats get its `scheduled_actions` and `get_datetime` tools (`tools()`), so what a chat schedules belongs to the host, and the Scheduled page calls
// the host's methods directly.
//
// The host lives on `globalThis`: Next gives each route its own copy of this module (and of the SDK), and the clock that starts runs is part of the copy that built the host.
import {
  Agent,
  type AgentConfig,
  type DeleteResult,
  getDatetimeTool,
  type ToolDefinition,
  telemetryBus,
} from "agent-accelerator";
import { type Delivery, parseDelivery } from "@/lib/deliveries";
import { SUBQ_MODEL } from "@/lib/model";
import type {
  PoolTool,
  RunDetail,
  RunSummary,
  ScheduledAction,
  ScheduledInput,
  ScheduledPatch,
} from "@/lib/schedule";
import { tidyScheduleCall } from "@/lib/schedule-call";
import { listRuns, readRun } from "./scheduled-runs";
import { sdkPrompts } from "./sdk-prompts";
import { apiKey, ensureSubq, HOME_DIR } from "./subq";

/** Bounds on ONE scheduled run. Runs repeat unattended, so a runaway one must not keep spending: these are tighter than a chat reply's. Raise them on purpose. */
export const SCHEDULE_LIMITS = {
  /** Spending of one run, retries included. A run over it is recorded as failed. */
  maxCostUsd: 1,
  /** The longest one run may take; an action may set a shorter limit of its own. */
  runTimeoutMs: 15 * 60_000,
} as const;

/** The name the actions are stored under (`task.json` of each action). */
export const HOST_NAME = "scheduler-host";

/**
 * What the Main Agent needs to know about scheduling in THIS app, added to the SDK's own manual of the `scheduled_actions` tool when it is handed to a chat (`chatTools`). It lives
 * in the tool's description and not in the chat's system prompt on purpose (see the note on INSTRUCTIONS in subq.ts: the system prompt's text decides whether SubQ shows the reasoning).
 * It is added to the finished description, not through the SDK's `prompts` override: that needs the SDK's own prompt files, which a bundled server cannot always read.
 */
export const APP_NOTES = `

IN THIS APP
- The worker has only one tool, get_datetime. Leave \`tools\` out unless the job needs today's date.
- A run's final answer is saved as its result. The worker cannot create files and has no web access. Ask it for a finished answer, not for a file, and do not promise the user live data it cannot fetch.
- After you schedule something, tell the user its name and when it first runs, and that they can see, edit or delete it on the Scheduled page in the sidebar.

MISTAKES THAT FAIL A CALL (check before you send create)
- timeToDeliver is "DD:HH:MM" on a 12-HOUR clock. HH is 01-12, never 13-23 and never 00. 9:00 PM tomorrow is "01:09:00" with meridiem "PM", not "01:21:00". Always give meridiem.
- startCookingInAdvance is how long before delivery the run starts, "DD:HH:MM" with minutes last: "00:00:10" is 10 minutes. Include it ("00:00:10" suits this worker). It must be shorter than repeatEvery.
- repeatEvery is a gap in the same format: every day "01:00:00", every week "07:00:00", every 2 hours "00:02:00", every 30 minutes "00:00:30".
- id is lowercase letters, digits and single dashes, at most 48 characters. For get, update, delete, run_now and skip use the FULL id from create or list: it ends in 6 random characters.
- Every number is two digits ("00:09:00", never "0:9:0" or "9:00").`;

/** The tools a scheduled run can be given, by name. Today only the clock; web search, fetch and the rest of the roadmap's tools are added here. */
export function workerPool(): Record<string, ToolDefinition> {
  return { get_datetime: getDatetimeTool };
}

/** Where the service gets its model and files; tests pass their own, the app uses the defaults. */
export interface ScheduleOptions {
  home?: string;
  /** The model of the host and its workers (`provider/model`). */
  model?: string;
  /** Anything else for the host agent (a test passes a scripted provider's `config`). */
  agent?: Partial<AgentConfig>;
  tools?: Record<string, ToolDefinition>;
}

// Scheduler events that mean "what the page shows may have changed".
const CHANGED = /^scheduled_action\./;

export class ScheduleService {
  readonly home: string;
  private readonly agent: Agent;
  private readonly pool: Record<string, ToolDefinition>;
  private readonly listeners = new Set<() => void>();
  private readonly deliveryListeners = new Set<(delivery: Delivery) => void>();
  private readonly stopListening: () => void;
  private closed = false;

  constructor(options: ScheduleOptions = {}) {
    ensureSubq();
    this.home = options.home ?? HOME_DIR;
    this.pool = options.tools ?? workerPool();
    const model = options.model ?? SUBQ_MODEL;
    const key = apiKey();
    this.agent = new Agent({
      name: HOST_NAME,
      model,
      ...(key ? { apiKey: key } : {}),
      home: this.home,
      // The host is never asked anything: it only owns the actions, so nothing of it is saved and it counts no history.
      stateless: true,
      instructions: "Owns the scheduled actions. Never asked anything itself.",
      // The scheduling tool's manual comes from here, and the SDK's built-in copy of it is wrong inside Next's bundle (see sdk-prompts.ts).
      prompts: sdkPrompts(),
      dynamicSubagents: {
        enabled: false,
        allowScheduledActions: true,
        model,
        tools: this.pool,
        scheduledActionBudget: { maxCostUsd: SCHEDULE_LIMITS.maxCostUsd },
        workerTimeoutMs: SCHEDULE_LIMITS.runTimeoutMs,
      },
      ...options.agent,
    });
    // The model reads this tool's description to learn how to schedule. If the SDK's manual is not in it, calls fail in ways nobody sees until a chat does: say so at once.
    if (!this.agent.tools.scheduled_actions?.description?.includes("COMMANDS"))
      console.error(
        "[subq] the scheduled_actions tool has no manual in its description: the Main Agent will get scheduling calls wrong. See src/server/sdk-prompts.ts.",
      );
    // Every scheduler event (created, started, ready, delivered, failed, missed, skipped, updated, deleted) tells the open page to read the list again.
    this.stopListening = telemetryBus.onEvent((event) => {
      if (CHANGED.test(event.code)) this.changed();
      if (event.code === "scheduled_action.delivered") {
        const delivery = parseDelivery(event.data);
        if (delivery) this.delivered(delivery);
      }
    });
  }

  // ------------------------------------------------------------------ actions

  /** Every action with its state and whether a run is going now, soonest delivery first (finished one-shots last). */
  list(): ScheduledAction[] {
    return this.agent.scheduled
      .list()
      .sort((a, b) =>
        (a.nextDeliverAt ?? "9999").localeCompare(b.nextDeliverAt ?? "9999"),
      );
  }

  /** One action by id, or undefined. */
  get(id: string): ScheduledAction | undefined {
    return this.agent.scheduled.list().find((a) => a.id === id);
  }

  /** The tools an action may be given. */
  tools(): PoolTool[] {
    return Object.entries(this.pool).map(([name, tool]) => ({
      name,
      description: tool.description ?? "",
    }));
  }

  /** Schedules a new action. Throws one error that lists every problem. */
  create(input: ScheduledInput): ScheduledAction {
    const record = this.agent.scheduled.create(input);
    return this.get(record.id) ?? { ...record, running: false };
  }

  /** Changes an action: only the fields in the patch. */
  update(id: string, patch: ScheduledPatch): ScheduledAction {
    const record = this.agent.scheduled.update(id, patch);
    return this.get(record.id) ?? { ...record, running: false };
  }

  /** Starts an action now, outside its schedule (also settles a missed run). The run goes on in the background. */
  run(id: string): ScheduledAction {
    const record = this.agent.scheduled.run(id);
    return this.get(record.id) ?? { ...record, running: true };
  }

  /** Ignores a missed run and waits for the next time (a one-shot becomes done). */
  skip(id: string): ScheduledAction {
    const record = this.agent.scheduled.skip(id);
    return this.get(record.id) ?? { ...record, running: false };
  }

  /** Deletes an action. While it runs nothing changes unless `force` (the run is aborted); `purge` also deletes its past results. */
  delete(
    id: string,
    options: { force?: boolean; purge?: boolean } = {},
  ): Promise<DeleteResult> {
    return this.agent.scheduled.delete(id, options);
  }

  // --------------------------------------------------------------------- runs

  /** The run history of an action, newest first. */
  runs(id: string): RunSummary[] {
    return listRuns(this.home, id);
  }

  /** One run in full, or an Error that says why not (the action does not exist, the file is gone). */
  show(id: string, file: string): RunDetail {
    const action = this.get(id);
    if (!action) throw new Error(`No scheduled action with id "${id}".`);
    return readRun(this.home, action, file);
  }

  // -------------------------------------------------------------------- chats

  /**
   * The tools a chat agent is given so the Main Agent can schedule work: `scheduled_actions` (create, list, get, update, delete, run_now, skip) and `get_datetime`.
   * They are the host's own, so an action made from a chat belongs to the host and keeps running after the chat is closed.
   */
  chatTools(): Record<string, ToolDefinition> {
    const out: Record<string, ToolDefinition> = {};
    for (const name of ["scheduled_actions", "get_datetime"]) {
      const tool = this.agent.tools[name];
      if (!tool) continue;
      if (name !== "scheduled_actions") {
        out[name] = tool;
        continue;
      }
      const run = tool.execute;
      out[name] = {
        ...tool,
        description: `${tool.description ?? ""}${APP_NOTES}`,
        // The slips the model was seen to make (see lib/schedule-call.ts) are fixed here instead of bounced back as errors.
        execute: (args, context) =>
          run(
            tidyScheduleCall(
              args as Record<string, unknown>,
              this.agent.scheduled.list().map((a) => a.id),
            ).args as typeof args,
            context,
          ),
      };
    }
    return out;
  }

  // ------------------------------------------------------------------- events

  /** Calls `listener` whenever any action changes. Returns the way to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Calls `listener` whenever a run's result is delivered (on its delivery time; for a run started by hand, when it finishes). Returns the way to stop. */
  onDelivered(listener: (delivery: Delivery) => void): () => void {
    this.deliveryListeners.add(listener);
    return () => this.deliveryListeners.delete(listener);
  }

  private delivered(delivery: Delivery): void {
    for (const listener of [...this.deliveryListeners]) {
      try {
        listener(delivery);
      } catch {
        // one broken listener (a closed page) must not stop the others
      }
    }
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // one broken listener (a closed page) must not stop the others
      }
    }
  }

  /** Stops the host. Actions stay on disk; they wait for the next host, as after a restart. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopListening();
    this.listeners.clear();
    this.deliveryListeners.clear();
    this.agent.close();
  }
}

// ----------------------------------------------------------------- the one host

const KEY = "__subqScheduleService";
type Holder = typeof globalThis & { [KEY]?: ScheduleService };

/**
 * The one host of this process, built on first use (and at server start: see instrumentation.ts, which is why actions run after a restart without anyone opening the page).
 * Throws when it cannot be built; callers that can do without scheduling (a chat) use `scheduleTools()`.
 */
export function schedule(): ScheduleService {
  const holder = globalThis as Holder;
  holder[KEY] ??= new ScheduleService();
  return holder[KEY];
}

/** The tools to give a chat agent, or none when the host cannot start (a chat still works without scheduling; the problem is logged once per call). */
export function scheduleTools(): Record<string, ToolDefinition> {
  try {
    return schedule().chatTools();
  } catch (err) {
    console.error("[subq] scheduled actions are unavailable:", err);
    return {};
  }
}
