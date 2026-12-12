// How the Main Agent's own sub agents show what they did. The SDK's hooks report every tool call of the Main Agent AND of the sub agents it started, with who made it (the Main Agent
// by its own name, a sub agent by the name it was given). This turns the sub agents' calls into the same step rows a research shows (a search with its hits, a page with its text, a
// tool with what it returned), each tied to the `subagents` call that was sending that sub agent to work, so the chat can put the steps inside that call's row. Pure: the server feeds it,
// the browser only reads its output.
import type { ResearchActivity } from "./protocol";
import {
  type HookCall,
  type HookWhere,
  stepOf,
  summarizeStep,
} from "./research";

/** The SDK's tool for starting and managing sub agents; the model calls it with a `command`. */
export const SUBAGENTS_TOOL = "subagents";

/** The Main Agent's name. The SDK's hooks tell who made a call by this name, and it is how the Main Agent's own calls are told from its sub agents': the agent is created with it (subq.ts) and the tracker is told it (helpers.ts). */
export const MAIN_AGENT_NAME = "subq";

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

// The SDK ends the id of a sub agent with a random tail ("pricing-1a2b3c4d"): the name it was given is what is before it.
const TAIL = /-[0-9a-f]{8}$/i;

/** The name a sub agent was given, from the full id the SDK returned for it. */
export const agentNameOfId = (id: string): string => id.replace(TAIL, "");

/** A `subagents` call that sends a sub agent to work: starting one (`spawn`, by the name it is given) or giving an open one more to do (`message`, by its id). Not `close` or `list`. */
export function drivenAgent(
  call: HookCall,
): { command: "spawn" | "message"; name: string } | undefined {
  if (call.name !== SUBAGENTS_TOOL) return undefined;
  const command = str(call.arguments.command);
  if (command === "spawn") {
    const name = str(call.arguments.name);
    return name ? { command, name } : undefined;
  }
  if (command === "message") {
    const id = str(call.arguments.id);
    return id ? { command, name: agentNameOfId(id) } : undefined;
  }
  return undefined;
}

/** What a `spawn` or `message` answers when the sub agent was started in the background (SDK 1.5.0): the worker's id is in it. */
const LAUNCHED = /^\[worker (\S+?)\] started in background/;

/**
 * The id of the sub agent a call started in the background, from the call's answer; undefined for any other answer. The SDK's answer of a sub agent is an object whose text is in
 * `xml` (the same text the model reads).
 */
export function launchedWorker(result: unknown): string | undefined {
  const text =
    typeof result === "string"
      ? result
      : typeof (result as { xml?: unknown } | null)?.xml === "string"
        ? (result as { xml: string }).xml
        : "";
  return LAUNCHED.exec(text)?.[1];
}

export interface SubAgentTracker {
  /**
   * Why this call must not run, or undefined. A sub agent's steps are matched to the call that is sending it to work by the sub agent's NAME (that is all the SDK reports with a step), so
   * two sub agents of the same name cannot work at once: the second call is refused, and the reason tells the model what to do.
   */
  refuse(call: HookCall): string | undefined;
  /** A tool call is about to run. */
  before(call: HookCall, where: HookWhere): void;
  /** A tool call has finished (`isError` when it failed). */
  after(
    call: HookCall,
    result: { result: unknown; isError?: boolean },
    where: HookWhere,
  ): void;
  /**
   * A sub agent that was started in the background has settled (it answered, failed or was stopped): its name is free again, and its steps go nowhere any more. The chat calls this
   * when the SDK reports it, because the call that started it has ended long before.
   */
  settled(callId: string, name: string): void;
}

/**
 * `emit` gets a step when it starts and again, with the same id, when it ends. The Main Agent's own calls (searches, scheduling, research) are not steps of a sub agent and make no
 * row here; they already have rows of their own in the chat.
 */
export function createSubAgentTracker(
  emit: (activity: ResearchActivity) => void,
  now: () => number = Date.now,
  /** The Main Agent's own name: it is what tells its calls from a sub agent's. */
  mainName = MAIN_AGENT_NAME,
): SubAgentTracker {
  // The `subagents` call that is sending each sub agent to work right now, by name; and the steps still going.
  const driver = new Map<string, string>();
  const open = new Map<string, ResearchActivity>();
  const key = (name: string): string => name.trim().toLowerCase();
  const isMain = (where: HookWhere): boolean =>
    !where.agentName || where.agentName === mainName;

  return {
    settled(callId, name) {
      if (driver.get(key(name)) === callId) driver.delete(key(name));
    },
    refuse(call) {
      const driven = drivenAgent(call);
      if (!driven || !driver.has(key(driven.name))) return undefined;
      return `A sub agent named "${driven.name}" is already working on another call. Start this one again under a different name (a word or two for its own part), or wait until that one has answered.`;
    },
    before(call, where) {
      if (isMain(where)) {
        const driven = drivenAgent(call);
        if (driven) driver.set(key(driven.name), call.id);
        // Closing a sub agent frees its name (it cannot be driven any more).
        if (
          call.name === SUBAGENTS_TOOL &&
          call.arguments.command === "close"
        ) {
          const id = str(call.arguments.id);
          if (id) driver.delete(key(agentNameOfId(id)));
        }
        return;
      }
      const owner = driver.get(key(where.agentName ?? ""));
      if (!owner) return;
      const what = stepOf(call);
      if (!what || what.label === "") return;
      const row: ResearchActivity = {
        id: call.id,
        kind: what.kind,
        by: where.agentName ?? "",
        call: owner,
        label: what.label,
        status: "running",
        at: now(),
      };
      open.set(call.id, row);
      emit(row);
    },
    after(call, result, where) {
      if (isMain(where)) {
        const driven = drivenAgent(call);
        // A call that failed or was refused starts nothing, so its name is free again. A sub agent started in the background is still at work: its name is kept until it settles.
        if (
          driven &&
          (result.isError || !launchedWorker(result.result)) &&
          driver.get(key(driven.name)) === call.id
        )
          driver.delete(key(driven.name));
        return;
      }
      const started = open.get(call.id);
      if (!started) return;
      open.delete(call.id);
      const summary = summarizeStep(
        started.kind === "helper" ? "tool" : started.kind,
        result,
      );
      emit({
        ...started,
        status: summary.status,
        ...(summary.detail ? { detail: summary.detail } : {}),
        ...summary.keep,
        ms: Math.max(0, now() - started.at),
      });
    },
  };
}
