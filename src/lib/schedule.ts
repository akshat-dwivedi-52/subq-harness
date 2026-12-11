// What the schedule API sends and takes, shared by the server and the Scheduled page. Types only (plus two constants): safe to import from the browser.
import type {
  ScheduledActionInput,
  ScheduledActionPatch,
  ScheduledActionRecord,
} from "agent-accelerator";

/** One scheduled action: the SDK's record whole (times are local clock strings `YYYY-MM-DDTHH:mm:ss`, no offset), plus whether a run is going right now. */
export type ScheduledAction = ScheduledActionRecord & { running: boolean };

/** What `POST /api/schedule` takes (the SDK's own input shape). */
export type ScheduledInput = ScheduledActionInput;
/** What `PATCH /api/schedule/<id>` takes: only the fields that change. */
export type ScheduledPatch = ScheduledActionPatch;

/** One tool a scheduled action may be given (the pool the host offers its workers). */
export interface PoolTool {
  name: string;
  description: string;
}

/** One line of an action's run history, newest first. */
export interface RunSummary {
  /** The run's file name inside the action's folder (`27-october-2026.md`); `GET /api/schedule/<id>/runs/<file>` takes it back. */
  file: string;
  status: "ok" | "failed" | string;
  startedAt?: string;
  finishedAt?: string;
  deliverAt?: string;
  late: boolean;
  model?: string;
  turns?: number;
  tokens?: number;
  /** Dollars. `null` = the run header says `unknown` (never shown as 0). Absent when nothing was spent. */
  costUsd?: number | null;
  error?: string;
}

/** One run in full: the header facts, the worker's result text and the definition the run was built from. */
export interface RunDetail {
  id: string;
  name: string;
  file: string;
  header: Record<string, string>;
  body: string;
  definition?: {
    role?: string;
    instructions: string;
    task: string;
    tools: string[];
  };
}

/** What `GET /api/schedule` answers. */
export interface ScheduleListing {
  actions: ScheduledAction[];
  tools: PoolTool[];
}

/** The most extra attempts a run may have (the waits are 5, 15, then 45 seconds: more never helps). */
export const RETRIES_MAX = 10;
/** An action's name is shown in a list: keep it short. */
export const NAME_MAX = 120;
