// One conversation = one SDK agent + everyone watching it. Runs are not tied to an HTTP request: a message starts a run in the background, and every event of it
// is pushed to every connected browser tab over one SSE channel (see app/api/chat/events). A tab that connects late (a reload, a second tab) starts with a snapshot,
// then follows live. Scheduled actions and helpers that finish while nobody is typing will use the same channel.
import {
  type Agent,
  type AssistantMessageEventStream,
  type ContentPart,
  formatErrorPlain,
  isAbortError,
  type StreamEvent,
  type ToolCallRecord,
  type ToolResultRecord,
} from "agent-accelerator";
import { SUBQ_CONTEXT_WINDOW } from "@/lib/model";
import type {
  AssistantStatus,
  AttachmentInfo,
  ContextMeter,
  Metrics,
  PendingMessage,
  ResearchActivity,
  ResearchLive,
  SendMode,
  ServerEvent,
  Snapshot,
  ToolCallInfo,
  ToolResultInfo,
  UserMessage,
} from "@/lib/protocol";
import { ReasoningFilter } from "@/lib/reasoning";
import { RESEARCH_ON_CONTEXT, RESEARCH_TOOL } from "@/lib/research";
import { liveFromDelta } from "@/lib/research-live";
import { clipArgs, resultText } from "@/lib/tools";
import { chats } from "./chats";
import { historyToChat } from "./history";
import {
  type ResearchLog,
  researchLog,
  type SavedResearch,
} from "./research-log";
import { apiKey, RUN_LIMITS } from "./subq";

type Listener = (event: ServerEvent) => void;

let counter = 0;
const nid = (prefix: string): string =>
  `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

// What the person reads when a run fails: the SDK's one-line message, except for the few failures that deserve a plain explanation.
function describe(err: unknown): string {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  if (status === 401 || status === 403)
    return `SubQ rejected the API key (HTTP ${status}). Check SUBQ_API_KEY in .env and restart the server.`;
  if (status === 429)
    return "SubQ is rate limiting this key (HTTP 429). Wait a moment and try again.";
  const name = (err as { name?: string } | null)?.name;
  // "[validation] [subq/subq-savant-1.4]: [subq/subq-savant-1.4] unsupported ..." -> "unsupported ...": the prefixes say what the reader already knows.
  if (name === "ValidationError")
    return formatErrorPlain(err).replace(/^(\[[^\]]*\]:?\s*)+/, "");
  if (name === "BudgetExceededError")
    return `This reply reached its spending limit ($${RUN_LIMITS.maxCostUsd}) and was stopped. ${formatErrorPlain(err)}`;
  return formatErrorPlain(err);
}

interface Run {
  /** The user message that started the run. */
  message: UserMessage;
  /** `now`: its bubble is already on screen. `onStart`: a follow-up that shows up when its turn comes. */
  deliver: "now" | "onStart";
}

export interface SendInput {
  text: string;
  prompt: string | ContentPart[];
  attachments: AttachmentInfo[];
  mode?: SendMode;
  /** Answer the prompt already in the history again (the previous attempt failed): nothing new is shown as a message. */
  retry?: boolean;
  /** The user turned on Deep research for this message: the Main Agent is told so, for this turn only. */
  research?: boolean;
}

// A reply being written: what has been shown so far, and the filter that keeps SubQ's encrypted reasoning out of it.
interface LiveReply {
  text: string;
  thinking: string;
  reasoning: ReasoningFilter;
  tools: ToolCallInfo[];
  /** What the Research Agent is doing while this turn's research call runs. */
  research: ResearchActivity[];
  /** What its agents are saying right now (a helper by its start row's id, the Research Agent by the research call's id). */
  researchLive: Record<string, ResearchLive>;
}
/** How often the latest live text of a research's agents is sent on. */
const LIVE_MS = 120;

const newLiveReply = (): LiveReply => ({
  text: "",
  thinking: "",
  reasoning: new ReasoningFilter(),
  tools: [],
  research: [],
  researchLive: {},
});

export class Conversation {
  readonly id: string;
  private readonly agent: Agent;
  private readonly listeners = new Set<Listener>();
  /** Replies being written right now, by message id: what a late joiner needs to catch up. */
  private readonly live = new Map<string, LiveReply>();
  private pending: PendingMessage[] = [];
  /** Ids of steers the model has not taken yet, oldest first (the SDK hands them over in that order). */
  private steers: string[] = [];
  private contextUsed: number | null = null;
  /** For the idle sweeper. */
  lastActive = Date.now();
  /** Set by `close()`: a run that is still winding down must not touch the closed agent, the listeners or the chat index. */
  private closed = false;

  constructor(
    id: string,
    agent: Agent,
    // The chat list this conversation records itself in (tests pass their own, so they never touch the real one).
    private readonly index: Pick<
      typeof chats,
      "recordMessage" | "touch"
    > = chats,
    // Present when this chat can do deep research (the Main Agent was given the Research Agent): `reset` starts the helper numbering over when a research begins.
    private readonly research?: { reset(): void },
    // Where what a research did is kept, so a reloaded chat can still show it (tests pass their own).
    private readonly log: Pick<ResearchLog, "load" | "save"> = researchLog,
  ) {
    this.id = id;
    this.agent = agent;
  }

  get busy(): boolean {
    return this.agent.isBusy;
  }

  get watchers(): number {
    return this.listeners.size;
  }

  // ---------------------------------------------------------------- watching

  /** Registers a listener and gives it the current state first; out: a function that stops listening. */
  subscribe(listener: Listener): () => void {
    this.lastActive = Date.now();
    listener(this.snapshot());
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      this.lastActive = Date.now();
    };
  }

  snapshot(): Snapshot {
    const messages = historyToChat(this.agent.context.messages, {
      running: this.agent.isBusy,
      research: this.savedResearch(),
    });
    // A reply that is still being written is not in the saved history yet; finished turns of the same run are (each turn is its own message).
    // The one exception: the SDK records a turn that asked for tools before the tools finish, so while they run that turn is both in the history and live. The live one wins.
    for (const reply of this.live.values()) {
      const last = messages.at(-1);
      if (
        last?.role === "assistant" &&
        last.tools?.length &&
        last.tools.every((call) => reply.tools.some((t) => t.id === call.id))
      )
        messages.pop();
    }
    for (const [id, reply] of this.live)
      messages.push({
        role: "assistant",
        id,
        text: reply.text,
        thinking: reply.thinking,
        ...(reply.tools.length > 0 ? { tools: reply.tools } : {}),
        ...(reply.research.length > 0 ? { research: reply.research } : {}),
        ...(Object.keys(reply.researchLive).length > 0
          ? { researchLive: reply.researchLive }
          : {}),
        ...(reply.reasoning.hidden ? { thinkingHidden: true } : {}),
        status: "streaming",
      });
    // The SDK keeps a prompt in the history even when its reply failed or was stopped, and an error is not saved. Idle with a prompt nobody answered, or with tool results
    // the model never got to answer: say so, with Retry.
    const last = this.agent.context.messages.at(-1)?.role;
    if (
      (messages.at(-1)?.role === "user" || last === "tool") &&
      !this.agent.isBusy &&
      this.live.size === 0
    )
      messages.push({
        role: "assistant",
        id: "unanswered",
        text: "",
        thinking: "",
        status: "error",
        error: "This message has no reply (the run failed or was stopped).",
      });
    return {
      t: "snapshot",
      conversationId: this.id,
      messages,
      pending: [...this.pending],
      busy: this.agent.isBusy,
      metrics: this.metrics(),
      context: this.context(),
      configured: Boolean(apiKey()),
      researchReady: this.research !== undefined,
    };
  }

  private emit(event: ServerEvent): void {
    if (this.closed) return;
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // a listener whose connection just closed must never break a run
      }
    }
  }

  // ----------------------------------------------------------------- metrics

  // The exact spending of the conversation (the agent and every helper), straight from the SDK. Unknown cost stays null, never 0.
  private metrics(): Metrics | null {
    const total = this.agent.usageReport().total;
    if (total.turns === 0) return null;
    return {
      calls: total.turns,
      inputTokens: total.tokens.input,
      outputTokens: total.tokens.output,
      cacheReadTokens: total.tokens.cacheRead,
      cacheHitRate: total.cacheHitRate,
      costUsd: total.cost.totalUsd,
      unpricedTurns: total.cost.unpricedTurns,
    };
  }

  private context(): ContextMeter {
    return { used: this.contextUsed, window: SUBQ_CONTEXT_WINDOW };
  }

  private pushMetrics(): void {
    if (this.closed) return;
    this.emit({
      t: "metrics",
      metrics: this.metrics(),
      context: this.context(),
    });
  }

  private pushState(): void {
    if (this.closed) return;
    this.emit({ t: "state", busy: this.agent.isBusy });
  }

  // ----------------------------------------------------------------- sending

  /**
   * Accepts a message. Idle: starts a reply. Busy: `steer` (default) joins the reply being written at its next step, `queue` runs after it, `interrupt` stops it and runs this next.
   * Returns at once; the reply arrives as events. In: the typed text, the prompt built from it and the files, out: what was done with it.
   */
  send(input: SendInput): SendMode {
    this.lastActive = Date.now();
    this.noteInIndex(() =>
      input.retry
        ? this.index.touch(this.id)
        : this.index.recordMessage(this.id, input.text, input.attachments),
    );
    const mode: SendMode = this.agent.isBusy
      ? input.mode && input.mode !== "ask"
        ? input.mode
        : "steer"
      : "ask";
    const message: UserMessage = {
      role: "user",
      id: nid("u"),
      text: input.text,
      attachments: input.attachments,
    };

    if (mode === "steer") {
      this.addPending({
        id: message.id,
        kind: "steer",
        text: message.text,
        attachments: message.attachments,
      });
      this.steers.push(message.id);
      this.agent.steer(input.prompt).then(
        (res) => this.steerSettled(message, res.text),
        (err) => this.steerSettled(message, undefined, err),
      );
    } else {
      if (mode === "queue")
        this.addPending({
          id: message.id,
          kind: "queue",
          text: message.text,
          attachments: message.attachments,
        });
      else if (!input.retry) this.emit({ t: "user", message });
      let stream: AssistantMessageEventStream;
      try {
        stream = this.agent.stream(
          input.prompt,
          mode === "ask"
            ? input.research && this.research
              ? { additionalContext: RESEARCH_ON_CONTEXT }
              : {}
            : { enqueue: mode },
        );
      } catch (err) {
        // Refused before any request (for example the SDK found no key): show it as a failed reply.
        this.removePending(message.id);
        const id = this.beginReply({ message, deliver: "now" });
        this.endReply(id, { status: "error", error: describe(err) });
        return mode;
      }
      void this.follow(stream, {
        message,
        deliver: mode === "queue" ? "onStart" : "now",
      });
    }
    // The SDK flips `isBusy` a moment after accepting the message.
    setTimeout(() => this.pushState(), 0);
    return mode;
  }

  /** Stops the reply being written (the text so far stays). Messages already waiting in the queue still run. */
  stop(): void {
    if (this.agent.isBusy) this.agent.interrupt();
  }

  private addPending(message: PendingMessage): void {
    this.pending.push(message);
    this.emit({ t: "pending", message });
  }

  private removePending(id: string): PendingMessage | undefined {
    const found = this.pending.find((p) => p.id === id);
    if (!found) return undefined;
    this.pending = this.pending.filter((p) => p.id !== id);
    this.emit({ t: "pending_gone", id });
    return found;
  }

  // A steer normally ends here without doing anything: the run it joined already told the story (see `steerTaken`).
  // The exception is a steer that arrived just after its run ended: the SDK then ran it as a run of its own, which nobody was following, so it is shown here, whole.
  private steerSettled(
    message: UserMessage,
    text: string | undefined,
    err?: unknown,
  ): void {
    this.steers = this.steers.filter((id) => id !== message.id);
    if (!this.removePending(message.id)) return;
    if (err !== undefined && isAbortError(err)) return;
    this.emit({ t: "user", message });
    const id = this.beginReply({ message, deliver: "now" });
    if (err !== undefined)
      this.endReply(id, { status: "error", error: describe(err) });
    else {
      this.appendText(id, "text", text ?? "");
      this.endReply(id, { status: "done" });
    }
    this.pushMetrics();
    setTimeout(() => this.pushState(), 0);
  }

  // ----------------------------------------------------------------- replies

  // Follows one run's stream to its end and turns it into events; in: send, out: nothing (it never throws).
  private async follow(
    stream: AssistantMessageEventStream,
    run: Run,
  ): Promise<void> {
    let id: string | null = null;
    // Starts when the reply does, not when the message was sent: a queued message waits behind the run in front of it.
    let startedAt = Date.now();
    const reply = (): string => {
      if (id === null) {
        startedAt = Date.now();
        id = this.beginReply(run);
      }
      return id;
    };
    try {
      for await (const event of stream) {
        const moved = this.onStream(event, reply());
        if (moved) {
          // A steer was taken: the text that follows is a new message, timed from here.
          id = moved;
          startedAt = Date.now();
        }
      }
      const res = await stream.result();
      const reason = res.finishReason;
      this.endReply(reply(), {
        status: "done",
        // `stop` is the normal end; anything else (length, max_turns, content_filter...) is worth a note under the reply.
        ...(reason && reason !== "stop" ? { finishReason: reason } : {}),
        durationMs: Date.now() - startedAt,
      });
    } catch (err) {
      if (isAbortError(err))
        this.endReply(reply(), {
          status: "stopped",
          durationMs: Date.now() - startedAt,
        });
      else
        this.endReply(reply(), {
          status: "error",
          error: describe(err),
          durationMs: Date.now() - startedAt,
        });
    } finally {
      // The last model call of a run has no tool step after it, so its tokens reach the totals only now.
      this.pushMetrics();
      this.noteInIndex(() => this.index.touch(this.id));
      setTimeout(() => this.pushState(), 0);
    }
  }

  // One stream event; in: the event and the reply it belongs to, out: another reply id when the event moved the text on to a new message (a steer was taken).
  private onStream(event: StreamEvent, id: string): string | undefined {
    switch (event.type) {
      case "text_delta":
        if (event.delta) this.appendText(id, "text", event.delta);
        return undefined;
      case "thinking_delta":
        if (event.thinkingDelta) this.showReasoning(id, event.thinkingDelta);
        return undefined;
      case "subagent_delta": {
        // The Research Agent's own words as it writes them (the plan, then the report), tagged with the research call's id.
        const live = event.toolCallId ? liveFromDelta(event) : undefined;
        if (event.toolCallId && live) this.researchLive(event.toolCallId, live);
        return undefined;
      }
      case "usage":
        // One per model call: what it was sent, plus what it wrote (that joins the history for the next call).
        if (event.usage)
          this.contextUsed = event.usage.inputTokens + event.usage.outputTokens;
        this.pushMetrics();
        return undefined;
      case "tool_start":
        this.startTools(id, event.toolCalls ?? []);
        // The SDK adds a call's tokens to the totals just before it announces that call's tools, so the strip moves during a long run, not only at its end.
        this.pushMetrics();
        return undefined;
      case "tool_end":
        this.finishTools(id, event.toolResults ?? []);
        this.pushMetrics();
        // The turn that asked for the tools is over; what the model says next is a new reply, below the tools.
        return this.continueReply(id);
      case "steer_injected":
        return this.steerTaken(id);
      default:
        return undefined;
    }
  }

  // The model just took the oldest waiting steer: it joins the conversation here, and the text that follows goes under it as a new message.
  // The live reply whose research call is running, with that call: where the steps and the live text of a research go.
  private runningResearch(): [string, LiveReply, ToolCallInfo] | undefined {
    for (const [id, reply] of this.live) {
      const call = reply.tools.find(
        (t) => t.name === RESEARCH_TOOL && t.status === "running",
      );
      if (call) return [id, reply, call];
    }
    return undefined;
  }

  /** The Research Agent or one of its helpers started or finished a step: it is shown under the research call that is running (a row with the same id is updated in place). */
  researchActivity(activity: ResearchActivity): void {
    const found = this.runningResearch();
    if (!found) return;
    const [id, reply, call] = found;
    const at = reply.research.findIndex((a) => a.id === activity.id);
    if (at >= 0) reply.research[at] = activity;
    else reply.research.push(activity);
    this.emit({ t: "research", id, activity });
    // The Research Agent acting (starting a helper, a search) means its turn of words is over: what it said then is not "now" any more, and it would stay on screen for minutes while
    // its helpers work.
    if (
      activity.by === "lead" &&
      activity.status === "running" &&
      reply.researchLive[call.id]
    ) {
      delete reply.researchLive[call.id];
      this.emit({ t: "research_live", id, key: call.id, live: null });
    }
    // An agent that has finished has said all it will: what it said as it went is replaced by its reply.
    if (activity.status !== "running" && reply.researchLive[activity.id]) {
      delete reply.researchLive[activity.id];
      this.emit({ t: "research_live", id, key: activity.id, live: null });
    }
  }

  // What running agents of a research are saying changes many times a second: the newest of each is sent at most this often.
  private pendingLive = new Set<string>();
  private liveTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * An agent of the running research (a helper, by the id of its start row, or the Research Agent, by the research call's id) said more. The latest is kept for anyone who joins, and
   * sent on at a gentle pace. Anything else (a follow-up to a helper, a research that has ended) is ignored.
   */
  researchLive(key: string, live: ResearchLive): void {
    const found = this.runningResearch();
    if (!found) return;
    const [, reply, call] = found;
    const isHelper = reply.research.some(
      (a) => a.id === key && a.kind === "helper" && a.status === "running",
    );
    if (key !== call.id && !isHelper) return;
    reply.researchLive[key] = live;
    this.pendingLive.add(key);
    this.liveTimer ??= setTimeout(() => this.flushLive(), LIVE_MS);
    this.liveTimer.unref?.();
  }

  // Sends the latest live text of every agent that changed since the last time, to the reply it belongs to.
  private flushLive(): void {
    this.liveTimer = undefined;
    const keys = [...this.pendingLive];
    this.pendingLive.clear();
    for (const [id, reply] of this.live)
      for (const key of keys) {
        const live = reply.researchLive[key];
        if (live) this.emit({ t: "research_live", id, key, live });
      }
  }

  // The model asked for tools: they are shown as running under this reply's text.
  private startTools(id: string, calls: ToolCallRecord[]): void {
    const reply = this.live.get(id);
    if (!reply || calls.length === 0) return;
    const started = calls.map(
      (call): ToolCallInfo => ({
        id: call.id,
        name: call.name,
        args: clipArgs(call.arguments),
        status: "running",
      }),
    );
    reply.tools.push(...started);
    if (started.some((call) => call.name === RESEARCH_TOOL)) {
      this.research?.reset();
      reply.research = [];
    }
    this.emit({
      t: "tool_start",
      id,
      calls: started.map(({ id: callId, name, args }) => ({
        id: callId,
        name,
        args,
      })),
    });
  }

  // The tools finished: each call gets its result (or its error), and the page is told.
  private finishTools(id: string, results: ToolResultRecord[]): void {
    const reply = this.live.get(id);
    if (!reply || results.length === 0) return;
    const out: ToolResultInfo[] = results.map((r) => ({
      id: r.id,
      result: resultText(r.result),
      ...(r.isError ? { isError: true } : {}),
      ...(r.durationMs === undefined ? {} : { durationMs: r.durationMs }),
    }));
    for (const r of out) {
      const call = reply.tools.find((t) => t.id === r.id);
      if (!call) continue;
      call.status = r.isError ? "error" : "done";
      call.result = r.result;
      if (r.durationMs !== undefined) call.durationMs = r.durationMs;
    }
    // The research is over: nothing is being said any more.
    if (
      out.some(
        (r) => reply.tools.find((t) => t.id === r.id)?.name === RESEARCH_TOOL,
      )
    ) {
      for (const key of Object.keys(reply.researchLive))
        this.emit({ t: "research_live", id, key, live: null });
      reply.researchLive = {};
    }
    // A research that has ended is saved now, with every helper and every step, so it can be read again later.
    if (
      out.some(
        (r) => reply.tools.find((t) => t.id === r.id)?.name === RESEARCH_TOOL,
      )
    )
      this.persistResearch(reply);
    this.emit({ t: "tool_end", id, results: out });
  }

  // What the saved research of this chat is, read once and again after it changed.
  private saved: SavedResearch | undefined;
  private savedResearch(): SavedResearch {
    this.saved ??= this.log.load(this.id);
    return this.saved;
  }

  // Keeps the steps of the research this reply made (running ones are kept as stopped), under the id of its call.
  private persistResearch(reply: LiveReply): void {
    const call = reply.tools.find((t) => t.name === RESEARCH_TOOL);
    if (!call || reply.research.length === 0) return;
    this.log.save(this.id, call.id, reply.research);
    this.saved = undefined;
  }

  // Ends this reply and starts the next one in the same run; in: the reply that just finished its turn, out: the id of the new one.
  private continueReply(currentId: string): string {
    this.endReply(currentId, { status: "done" });
    const next = nid("a");
    this.live.set(next, newLiveReply());
    this.emit({ t: "assistant_start", id: next });
    return next;
  }

  private steerTaken(currentId: string): string | undefined {
    const steerId = this.steers.shift();
    const item = steerId ? this.removePending(steerId) : undefined;
    if (!item) return undefined;
    this.endReply(currentId, { status: "done" });
    this.emit({
      t: "user",
      message: {
        role: "user",
        id: item.id,
        text: item.text,
        attachments: item.attachments,
      },
    });
    const next = nid("a");
    this.live.set(next, newLiveReply());
    this.emit({ t: "assistant_start", id: next });
    return next;
  }

  private beginReply(run: Run): string {
    if (run.deliver === "onStart") {
      this.removePending(run.message.id);
      this.emit({ t: "user", message: run.message });
    }
    const id = nid("a");
    this.live.set(id, newLiveReply());
    this.emit({ t: "assistant_start", id });
    return id;
  }

  // One piece of reasoning: words are shown; SubQ's encrypted token (see lib/reasoning.ts) is not, and the reply is marked instead.
  private showReasoning(id: string, piece: string): void {
    const reply = this.live.get(id);
    if (!reply) return;
    const { show, becameHidden } = reply.reasoning.push(piece);
    if (show) this.appendText(id, "thinking", show);
    if (becameHidden) this.emit({ t: "thinking_hidden", id });
  }

  private appendText(
    id: string,
    field: "text" | "thinking",
    delta: string,
  ): void {
    const reply = this.live.get(id);
    if (reply) reply[field] += delta;
    this.emit({ t: field, id, delta });
  }

  private endReply(
    id: string,
    end: {
      status: Exclude<AssistantStatus, "streaming">;
      finishReason?: string;
      error?: string;
      durationMs?: number;
    },
  ): void {
    // Reasoning that started like a token but was words after all (a start too short to tell) was held back: show it before the reply closes.
    const live = this.live.get(id);
    const held = live?.reasoning.flush();
    if (held) this.appendText(id, "thinking", held);
    // A research that was stopped or failed never reaches its tool's end: what it did so far is kept here.
    if (live && end.status !== "done") this.persistResearch(live);
    this.live.delete(id);
    this.emit({ t: "assistant_end", id, ...end });
  }

  // ---------------------------------------------------------------- lifetime

  /** Lets go of the agent (and its session folder lock). The saved conversation stays; opening it again resumes it. */
  /** Tells everyone watching that this conversation was deleted, so their tabs move on to a blank chat. */
  announceDeleted(): void {
    this.emit({ t: "deleted" });
  }

  close(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = undefined;
    this.closed = true;
    this.listeners.clear();
    this.agent.close();
  }

  // The sidebar's index is a convenience: failing to update it (a full disk, a read-only folder) must never stop a message or end a reply.
  private noteInIndex(update: () => void): void {
    if (this.closed) return;
    try {
      update();
    } catch (err) {
      console.warn("[subq] could not update the chat list:", err);
    }
  }
}
