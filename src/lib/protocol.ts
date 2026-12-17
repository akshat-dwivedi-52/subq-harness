// What the server and the browser say to each other. Types only (plus two tiny constants), so both sides import it.

/** How a message that arrives while a reply is still being written is handled. `ask` is a message sent to an idle conversation. */
import type { ApprovalInfo, ApprovalMode, Decision } from "./approvals";
export type SendMode = "ask" | "steer" | "queue" | "interrupt";
export const BUSY_MODES = ["steer", "queue", "interrupt"] as const;

/** Spending of one conversation (the agent and every helper below it), as the usage strip shows it. Unknown cost is null, never 0. */
export interface Metrics {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** 0 to 1, or null when nothing was sent yet. */
  cacheHitRate: number | null;
  costUsd: number | null;
  /** Calls with no known price: above 0, the cost is a lower bound. */
  unpricedTurns: number;
}

/** How full the model's context is: what the last model call was sent plus what it wrote (that joins the history for the next call). */
export interface ContextMeter {
  /** Null until this server process has seen a model call of the conversation. */
  used: number | null;
  /** Null when model-prices.json gives no context window. */
  window: number | null;
}

export interface AttachmentInfo {
  name: string;
  kind: "image" | "text";
  /** Path to fetch the picture (`/api/attachment/<id>`), when registered on the server. */
  src?: string;
}

export interface UserMessage {
  role: "user";
  id: string;
  text: string;
  attachments: AttachmentInfo[];
}

export type AssistantStatus = "streaming" | "done" | "stopped" | "error";

/** What a tool call that never got a result says: the run ended while it was going. */
export const NO_RESULT_NOTE =
  "No result was recorded: the run ended before the tool finished.";

/** One tool call a reply made: what the model asked for, and what came back. */
export interface ToolCallInfo {
  id: string;
  name: string;
  /** The arguments as the model wrote them (very long text is cut, see lib/tools.ts). */
  args: Record<string, unknown>;
  /** `stopped`: the reply ended (Stop, or the server went down) before the tool finished. */
  status: "running" | "done" | "error" | "stopped";
  /** What the tool returned, as text (cut when long). Absent while it runs. */
  result?: string;
  durationMs?: number;
}

/** One hit of a web search, as the search returned it. */
export interface ResearchSource {
  title?: string;
  url?: string;
  snippet?: string;
}

/**
 * One thing the Research Agent (or one of its helpers) did while researching: a search, a page it read, any other tool, or a helper it started. Shown under the `deep-research` call,
 * every helper with all of its own steps. Saved with the chat once the research ends.
 */
export interface ResearchActivity {
  /** The tool call's id: the same one when it starts and when it ends, so the row updates in place. */
  id: string;
  /** `helper` is the Research Agent starting a helper (the helper's steps are the other rows whose `by` is its `worker`); `tool` is any other tool a step called. */
  kind: "search" | "read" | "helper" | "tool";
  /** Who did it: "lead" (the Research Agent itself) or "Sub Agent 2" (one of the parallel sub agents it started, numbered in the order it started them; researches saved before the rename say "Helper 2"). */
  by: string;
  /** The query, the address, the tool's name, or what the helper was asked. */
  label: string;
  /** `stopped`: the research was stopped while this step was still going. */
  status: "running" | "done" | "error" | "stopped";
  /** How it went, once it has: "8 results", the page's title, the reason it failed. */
  detail?: string;
  /** When it began (milliseconds since 1970), and how long it took once it ended. */
  at: number;
  ms?: number;
  /** A `helper` row: the name its steps carry in `by` ("Sub Agent 2"), and the whole of what it was asked (`label` is the one-line version). */
  worker?: string;
  task?: string;
  /** A step of one of the MAIN AGENT's own sub agents (not of a research): the id of the `subagents` call (a start or a follow-up message) that was sending that sub agent to work. `by` is its name. */
  call?: string;
  /** A search: what it found. */
  sources?: ResearchSource[];
  /** A page: the start of its text. A `helper` row: what the helper replied. A tool: what it returned. An error: what went wrong. (Cut when long.) */
  text?: string;
}

/** What a running agent of a research is saying right now (the end of the current model turn: its text, and its reasoning when SubQ left it readable). Live only: never saved, replaced as it grows. */
export interface ResearchLive {
  text?: string;
  thinking?: string;
}

/** What one tool call returned. */
export interface ToolResultInfo {
  id: string;
  /** The result as text (cut when long). */
  result: string;
  isError?: boolean;
  durationMs?: number;
}

/**
 * One model turn: its reasoning, its text and the tool calls it made. A reply that uses tools is several of these in a row (the turn that asks for the tool, then the turn that
 * answers after the result), each its own message, so the order on screen is the order it happened in.
 */
export interface AssistantMessage {
  role: "assistant";
  id: string;
  text: string;
  thinking: string;
  /** The tools this turn called, in order. */
  tools?: ToolCallInfo[];
  /** What the Research Agent did while this turn's `deep_research` call ran (saved with the chat once the research ends: see server/research-log.ts). */
  research?: ResearchActivity[];
  /** What the agents of that research are saying right now, by the id of a helper's start row, or by the research call's own id for the Research Agent itself. Live only. */
  researchLive?: Record<string, ResearchLive>;
  /** SubQ returned (part of) the reasoning encrypted: it is not shown, and this says it existed. */
  thinkingHidden?: boolean;
  /** When the first reasoning arrived and when it stopped (the answer began, or the reply ended), in this browser's milliseconds. A reply restored from disk has none of these: it has `thinkingMs` instead. */
  thinkingStartedAt?: number;
  thinkingEndedAt?: number;
  /** How long the model spent on its reasoning, as the SDK recorded it: what a reply restored from disk shows ("Thought for 9s"), since it has no browser timing. */
  thinkingMs?: number;
  status: AssistantStatus;
  /** Why the model stopped when that is worth a note (`length`, `max_turns`, `content_filter`...). Normal ends leave it out. */
  finishReason?: string;
  error?: string;
  /** How long this turn took (its model request to the end of its tools), for the footer of a finished reply. */
  durationMs?: number;
  /**
   * Only on the reply that ENDS a task that took several runs (a research or a sub agent worked in the background): how long the whole task took, from the first prompt to this answer, in
   * wall-clock time ("Worked for 6m 52s"). `durationMs` is still this one turn. Arrives with the reply on a reload, and as a `work` event when it is known live.
   */
  workMs?: number;
}

export type ChatMessage = UserMessage | AssistantMessage;

/** A message that was accepted but is not part of the conversation yet: a steer waiting for the model's next step, or a follow-up waiting for its turn. */
export interface PendingMessage {
  id: string;
  kind: "steer" | "queue";
  text: string;
  attachments: AttachmentInfo[];
}

export interface Snapshot {
  t: "snapshot";
  /** Questions waiting for the person (a tool wants to change something), and whether edits are let through without asking. A page that opens in the middle needs both. */
  approvals: ApprovalInfo[];
  approvalMode: ApprovalMode;
  conversationId: string;
  messages: ChatMessage[];
  pending: PendingMessage[];
  busy: boolean;
  metrics: Metrics | null;
  context: ContextMeter;
  /** False when SUBQ_API_KEY is missing from the server's environment (.env): the UI says so instead of failing on the first send. */
  configured: boolean;
  /** True when deep research can run here (a TinyFish key is in the environment): the prompt box offers it only then. */
  researchReady: boolean;
}

/** One saved conversation as the sidebar lists it. */
export interface ChatSummary {
  id: string;
  /** What the sidebar shows: the first message by default, or what the person renamed it to. */
  title: string;
  pinned: boolean;
  /** When it was pinned (pinned chats are listed most recently pinned first); null when not pinned. */
  pinnedAt: number | null;
  /** The project this chat belongs to; null for a chat outside any project. */
  projectId: string | null;
  createdAt: number;
  /** Last activity, milliseconds since 1970. */
  updatedAt: number;
  /** A reply is being written in it right now (it keeps running when another chat is open). */
  busy: boolean;
}

/** Everything the server pushes on `GET /api/chat/events`, one JSON object per SSE message. A new connection always starts with a snapshot. */
export type ServerEvent =
  | Snapshot
  | { t: "user"; message: UserMessage }
  | { t: "pending"; message: PendingMessage }
  | { t: "pending_gone"; id: string }
  | { t: "assistant_start"; id: string }
  | { t: "text"; id: string; delta: string }
  | { t: "thinking"; id: string; delta: string }
  /** The reasoning of this reply arrives as an opaque encrypted token: nothing of it is sent, only this. */
  | { t: "thinking_hidden"; id: string }
  /** A tool asks the person before it changes something (see lib/approvals.ts); `approval_done` closes the question, whoever answered it. */
  | { t: "approval"; approval: ApprovalInfo }
  | { t: "approval_done"; id: string; decision: Decision }
  | { t: "approval_mode"; mode: ApprovalMode }
  /** A sub agent started in the background has settled: its call (in the reply `replyId`) gets its answer. */
  | {
      t: "subagent_done";
      callId: string;
      replyId: string;
      status: "done" | "error" | "stopped";
      text: string;
      /** How long it worked, from the call that started it to its answer (not the ~2 ms the launch call took). */
      durationMs: number;
    }
  /** What a running agent of the research is saying changed (`live` null: it said all it will). `key` is a helper's start row id, or the research call's id for the Research Agent. */
  | { t: "research_live"; id: string; key: string; live: ResearchLive | null }
  /** The Research Agent did, or finished, something: the row with this id is added or updated. */
  | { t: "research"; id: string; activity: ResearchActivity }
  /** The model asked for these tools: they are running now. */
  | {
      t: "tool_start";
      id: string;
      calls: Pick<ToolCallInfo, "id" | "name" | "args">[];
    }
  /** They finished. The reply ends here; what the model says next is a new reply. */
  | {
      t: "tool_end";
      id: string;
      results: ToolResultInfo[];
    }
  | {
      t: "assistant_end";
      id: string;
      status: Exclude<AssistantStatus, "streaming">;
      finishReason?: string;
      error?: string;
      durationMs?: number;
    }
  | { t: "metrics"; metrics: Metrics | null; context: ContextMeter }
  | { t: "state"; busy: boolean }
  /** The task that ended with this reply took `ms` in all (see `AssistantMessage.workMs`). Sent when the run that ended it is over, since only then is the SDK's figure final. */
  | { t: "work"; id: string; ms: number }
  /** This conversation was deleted (from another tab): leave it. */
  | { t: "deleted" };

/** Limits shared by the prompt box (before upload) and the server (before the model). */
export const LIMITS = {
  maxFiles: 10,
  maxTextBytes: 2 * 1024 * 1024,
  maxImageBytes: 10 * 1024 * 1024,
  maxTextChars: 1_000_000,
} as const;
