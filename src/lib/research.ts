// How the Research Agent's tool calls become the live activity list under a `deep_research` call. The SDK's hooks tell us every tool call of the Research Agent AND of the helpers it
// starts (with who made it); this turns that into three kinds of row: searches, pages read, and helpers started. Pure: the server feeds it, the browser only reads its output.
import type { ResearchActivity, ResearchSource } from "./protocol";
import { agentNameOfId, launchedWorker } from "./subagents";

/** What a hook says about the call and where it ran (the parts of the SDK's types this needs). */
export interface HookCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
export interface HookWhere {
  agentName?: string;
  sessionId?: string;
}

/** What a helper was asked, for its row: without the "Today is <date>." the Research Agent starts every task with (the helper needs it, the reader does not) or a "Sub-question:" label. */
export function helperTopic(task: string): string {
  const clean = task
    .trim()
    .replace(/^today is [^.\n]{3,60}\.\s*/i, "")
    .replace(/^(sub-?question|task|your task)\s*[:\-–]\s*/i, "")
    .replace(/\s+/g, " ");
  return clean === "" ? task.trim() : clean;
}

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

/** A tool's result as text, whatever it came back as (a plain string, a delegation envelope with `xml`, or JSON). */
export function resultAsText(result: unknown): string {
  if (typeof result === "string") return result;
  if (
    result &&
    typeof result === "object" &&
    typeof (result as { xml?: unknown }).xml === "string"
  )
    return (result as { xml: string }).xml;
  try {
    return JSON.stringify(result) ?? "";
  } catch {
    return String(result);
  }
}

/** `example.com/path` from an address (without the scheme, `www.` and any query); the text as it is when it is not an address. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
    return clip(`${u.hostname.replace(/^www\./, "")}${path}`, 70);
  } catch {
    return clip(url, 70);
  }
}

/** The host of an address, for the source list; undefined when it is not one. */
export function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** A sub agent's name as the chat shows it. Researches saved before the rename carry "Helper 2": they read "Sub Agent 2" too. */
export function agentLabel(name: string): string {
  return name.replace(/^Helper (\d+)$/, "Sub Agent $1");
}

/** The name the Main Agent calls the Research Agent by. The SDK builds it from the agent's spec; a test checks that it really is this. */
export const RESEARCH_TOOL = "deep-research";

/** What the Main Agent is told, for ONE message, when the user turned on Deep research in the prompt box. It is added to that turn only (the SDK's `additionalContext`), so the stable system prompt is untouched. */
export const RESEARCH_ON_CONTEXT = `The user turned on Deep research for this message. Use the ${RESEARCH_TOOL} tool for it instead of answering from memory: first turn their request into a precise brief for the Research Agent, as that tool's description explains. If the request is too vague to brief, ask one short question first.`;

/** The SDK saves a turn's `additionalContext` as a prefix of the user's message ("[Additional Context]\n<text>\n\n<what they typed>"). The chat must show only what they typed. */
export function withoutResearchHint(text: string): string {
  const prefix = `[Additional Context]\n${RESEARCH_ON_CONTEXT}`;
  return text.startsWith(prefix) ? text.slice(prefix.length).trimStart() : text;
}

/** How much of a result is kept with its step: the results are for reading afterwards, not for the model, so they are cut. */
export const KEEP = {
  /** Hits kept from one search, and the length of each part of a hit. */
  hits: 10,
  title: 200,
  url: 400,
  snippet: 400,
  /** The start of a page, a tool's result, an error. */
  excerpt: 1500,
  /** What a helper replied. */
  reply: 8000,
  /** What a helper was asked, in full. */
  task: 3000,
} as const;

export interface ResearchTracker {
  /** A helper that was started in the background has answered (`error` when it failed): its row ends with its reply. */
  helperSettled(workerId: string, reply: string, error?: string): void;
  /** The ids of the helpers started in the background that have not answered yet. */
  unsettledHelpers(): string[];
  /** A tool call is about to run. */
  before(call: HookCall, where: HookWhere): void;
  /** A tool call has finished (`isError` when it failed). */
  after(
    call: HookCall,
    result: { result: unknown; isError?: boolean },
    where: HookWhere,
  ): void;
  /**
   * Reserves a name for a helper that is about to be started: true if it was free. A name is used once per research, because a helper's steps are told apart by it (the SDK reports each
   * step with the name its helper was given); the Research Agent is made to pick another name when it is taken.
   */
  claimHelper(name: string): boolean;
  /** A new research starts: helper numbering begins again at 1. */
  reset(): void;
}

/**
 * What a tool call is, as one step: a search, a page, or any other tool. Nothing for the SDK's `subagents` tool, which starts or manages a sub agent and is not a step of anything.
 * Shared by the research tracker and the Main Agent's sub agent tracker, so a step looks the same under both.
 */
export function stepOf(
  call: HookCall,
): { kind: "search" | "read" | "tool"; label: string } | undefined {
  const a = call.arguments;
  if (call.name === "web_search")
    return { kind: "search", label: clip(str(a.query) ?? "", 140) };
  if (call.name === "web_fetch")
    return { kind: "read", label: str(a.url) ?? "" };
  if (call.name === "subagents") return undefined;
  return { kind: "tool", label: call.name };
}

/** How a step went and what is kept of what it returned (hits, the start of a page or a tool's result, the reason it failed). */
export function summarizeStep(
  kind: "search" | "read" | "tool",
  result: { result: unknown; isError?: boolean },
): {
  status: "done" | "error";
  detail?: string;
  keep: Pick<ResearchActivity, "sources" | "text">;
} {
  const text = resultAsText(result.result);
  const status = result.isError ? "error" : "done";
  let detail: string | undefined;
  let keep: Pick<ResearchActivity, "sources" | "text"> = {};
  if (kind === "search" && !result.isError) {
    const sources = hitsOf(result.result);
    detail = sources
      ? `${sources.length} ${sources.length === 1 ? "result" : "results"}`
      : undefined;
    if (sources) keep = { sources };
  } else if (kind === "read" && !result.isError) {
    const page = result.result as
      | { title?: unknown; text?: unknown }
      | undefined;
    detail = str(page?.title);
    if (str(page?.text))
      keep = { text: clip(str(page?.text) ?? "", KEEP.excerpt) };
  } else if (kind === "tool" && !result.isError) {
    if (text.trim()) keep = { text: clip(text.trim(), KEEP.excerpt) };
    detail = clip(text.replace(/\s+/g, " ").trim(), 100) || undefined;
  }
  if (status === "error") {
    if (!detail) detail = clip(text.replace(/\s+/g, " "), 140);
    if (!keep.text) keep = { ...keep, text: clip(text.trim(), KEEP.excerpt) };
  }
  return { status, ...(detail ? { detail } : {}), keep };
}

// What a search found, kept as short hits.
function hitsOf(result: unknown): ResearchSource[] | undefined {
  const list = (result as { results?: unknown } | undefined)?.results;
  if (!Array.isArray(list)) return undefined;
  return list.slice(0, KEEP.hits).flatMap((r): ResearchSource[] => {
    if (!r || typeof r !== "object") return [];
    const { title, url, snippet } = r as Record<string, unknown>;
    const hit: ResearchSource = {
      ...(str(title) ? { title: clip(str(title) ?? "", KEEP.title) } : {}),
      ...(str(url) ? { url: clip(str(url) ?? "", KEEP.url) } : {}),
      ...(str(snippet)
        ? { snippet: clip(str(snippet) ?? "", KEEP.snippet) }
        : {}),
    };
    return hit.title || hit.url ? [hit] : [];
  });
}

// "[worker researcher-9e89de12] replied:\n<text>" (or "failed: <why>") as the helper's text.
const WORKER_HEADER = /^\[worker [^\]]+\] (replied|failed):\s*/;

/**
 * The most of the helpers' answers, ALL TOGETHER, that goes to the lead (about 16k tokens): each helper gets an equal share of it. A helper has a small budget and is told to be brief (real
 * replies were about 8k characters each, 40k for five), so this only stops a runaway reply from filling the lead's context. It is deliberate and not left to the SDK's default cap of 20,000
 * characters for any tool result, which cut a real run's five answers to the first two and a half: the lead never saw the other helpers and started new ones to find what they had found.
 */
export const LEAD_ANSWERS_CHARS = 64_000;

/** What one helper answered when it settled: `error` when it failed (then `text` is empty or partial). */
export interface HelperAnswer {
  id: string;
  text: string;
  error?: string;
}

/**
 * What the lead's `wait_for_helpers` hands back: every helper's answer, in the order they were started, each under its name and id (the id is what the lead needs to close it). The answers must
 * be IN THIS RESULT: the tool used to say "their answers are in the conversation" and leave it to the SDK to put them there, and in a real run it did not (the lead wrote its report from its own
 * six searches while five helpers' work, most of the research, was thrown away). The line the result starts with is the one the lead is told to wait for.
 */
export function formatHelperAnswers(
  answers: readonly HelperAnswer[],
  total = LEAD_ANSWERS_CHARS,
): string {
  if (answers.length === 0)
    return "Every helper has answered. No helper was still outstanding: their answers came with an earlier call to this tool, or you started none.";
  const max = Math.floor(total / answers.length);
  const parts = answers.map((a) => {
    const failed = a.error !== undefined;
    const body = (a.error ?? a.text).replace(WORKER_HEADER, "").trim();
    const cut =
      body.length > max
        ? `${body.slice(0, max)}\n[${body.length - max} characters cut]`
        : body;
    const title = `### ${agentNameOfId(a.id)} (id: ${a.id})${failed ? " FAILED" : ""}`;
    return `${title}\n${cut || "(it gave no answer)"}`;
  });
  return `Every helper has answered. Their answers are below, in the order you started them.\n\n${parts.join("\n\n")}`;
}

/**
 * Turns hook calls into activity rows. `emit` gets a row when something starts and again, with the same id, when it ends. A helper is "Helper 1", "Helper 2"... in the order the Research
 * Agent started them, and its steps carry that name: they are matched by the name it was given (see `claimHelper`). The Research Agent's own calls are "lead". Starting a helper is a row;
 * so is every other tool call except the Research Agent managing its helpers (messaging, closing, listing them).
 */
export function createResearchTracker(
  emit: (activity: ResearchActivity) => void,
  now: () => number = Date.now,
  /** The Research Agent's own name: it is what tells its calls from a helper's. */
  leadName = "research-agent",
): ResearchTracker {
  // The label ("Sub Agent 2") of every helper, by the name it was given; and the rows still going.
  const helpers = new Map<string, string>();
  const open = new Map<string, ResearchActivity>();
  // A helper started in the background (SDK 1.5.0) is still at work after its start call has answered: its row stays running until it settles (`helperSettled`).
  const launched = new Map<string, { callId: string; workerId: string }>();
  const key = (name: string): string => name.trim().toLowerCase();

  // The label of whoever made a call; a helper not seen before (its name was never claimed) gets the next number.
  const labelFor = (name: string | undefined): string => {
    if (!name || name === leadName) return "lead";
    const k = key(name);
    let label = helpers.get(k);
    if (!label) {
      label = `Sub Agent ${helpers.size + 1}`;
      helpers.set(k, label);
    }
    return label;
  };

  const describe = (
    call: HookCall,
  ): { kind: ResearchActivity["kind"]; label: string } | undefined => {
    const a = call.arguments;
    if (call.name === "subagents")
      return str(a.command) === "spawn"
        ? {
            kind: "helper",
            label: clip(
              helperTopic(str(a.task) ?? str(a.name) ?? "a helper"),
              160,
            ),
          }
        : undefined;
    return stepOf(call);
  };

  return {
    reset() {
      helpers.clear();
      open.clear();
      launched.clear();
    },
    claimHelper(name) {
      if (helpers.has(key(name))) return false;
      labelFor(name);
      return true;
    },
    before(call, where) {
      const what = describe(call);
      if (!what || what.label === "") return;
      const isSpawn = what.kind === "helper";
      const activity: ResearchActivity = {
        id: call.id,
        kind: what.kind,
        // A helper is started by the Research Agent; its own steps carry its name.
        by: isSpawn ? "lead" : labelFor(where.agentName),
        ...(isSpawn
          ? {
              worker: labelFor(str(call.arguments.name) ?? "helper"),
              task: clip(
                helperTopic(str(call.arguments.task) ?? ""),
                KEEP.task,
              ),
            }
          : {}),
        label: what.label,
        status: "running",
        at: now(),
      };
      open.set(call.id, activity);
      emit(activity);
    },
    after(call, result, where) {
      const started = open.get(call.id);
      const what = describe(call);
      if (!started && !what) return;
      const text = resultAsText(result.result);
      const workerId = launchedWorker(result.result);
      if (what?.kind === "helper" && !result.isError && workerId) {
        // started in the background: the row goes on until the helper has answered
        launched.set(key(agentNameOfId(workerId)), {
          callId: call.id,
          workerId,
        });
        return;
      }
      let status: ResearchActivity["status"] = result.isError
        ? "error"
        : "done";
      let detail: string | undefined;
      let keep: Pick<ResearchActivity, "sources" | "text"> = {};
      const kind = started?.kind ?? what?.kind;
      if (kind === "helper") {
        const reply = text.replace(WORKER_HEADER, "");
        // "failed:" is a helper that broke; "Error:" is the SDK refusing the request itself (a name or a task was missing).
        if (/^\[worker [^\]]+\] failed:/.test(text) || /^Error:/.test(text)) {
          status = "error";
          detail = clip(reply.replace(/\s+/g, " "), 140);
        }
        if (reply.trim()) keep = { text: clip(reply.trim(), KEEP.reply) };
        if (status === "error") {
          if (!detail) detail = clip(text.replace(/\s+/g, " "), 140);
          if (!keep.text)
            keep = { ...keep, text: clip(text.trim(), KEEP.excerpt) };
        }
      } else {
        // a search, a page, any other tool: summed up the same way under a research and under the Main Agent's sub agents
        const summary = summarizeStep(kind ?? "tool", result);
        status = summary.status;
        detail = summary.detail;
        keep = summary.keep;
      }
      const base: ResearchActivity = started ?? {
        id: call.id,
        kind: what?.kind ?? "search",
        by: labelFor(where.agentName),
        label: what?.label ?? call.name,
        status: "running",
        at: now(),
      };
      const done: ResearchActivity = {
        ...base,
        status,
        ...(detail ? { detail } : {}),
        ...keep,
        ms: Math.max(0, now() - base.at),
      };
      open.delete(call.id);
      emit(done);
    },
    helperSettled(workerId, reply, error) {
      const name = key(agentNameOfId(workerId));
      const hit = launched.get(name);
      const started = hit ? open.get(hit.callId) : undefined;
      if (!hit || !started) return;
      launched.delete(name);
      open.delete(hit.callId);
      const failed = error !== undefined;
      const text = (failed ? error : reply).replace(WORKER_HEADER, "");
      emit({
        ...started,
        status: failed ? "error" : "done",
        ...(failed ? { detail: clip(text.replace(/\s+/g, " "), 140) } : {}),
        ...(text.trim()
          ? { text: clip(text.trim(), failed ? KEEP.excerpt : KEEP.reply) }
          : {}),
        ms: Math.max(0, now() - started.at),
      });
    },
    unsettledHelpers() {
      return [...launched.values()].map((h) => h.workerId);
    },
  };
}

/** The numbers the panel shows. */
export function researchStats(activities: readonly ResearchActivity[]): {
  searches: number;
  pages: number;
  helpers: number;
  running: number;
  failed: number;
} {
  return {
    searches: activities.filter((a) => a.kind === "search").length,
    pages: activities.filter((a) => a.kind === "read").length,
    helpers: activities.filter((a) => a.kind === "helper").length,
    running: activities.filter((a) => a.status === "running").length,
    failed: activities.filter((a) => a.status === "error").length,
  };
}
