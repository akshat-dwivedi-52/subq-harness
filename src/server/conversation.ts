// One conversation = one SDK agent + everyone watching it. Runs are not tied to an HTTP request: a message starts a run in the background, and every event of it
// is pushed to every connected browser tab over one SSE channel (see app/api/chat/events). A tab that connects late (a reload, a second tab) starts with a snapshot,
// then follows live. Scheduled actions and helpers that finish while nobody is typing will use the same channel.
import path from "node:path";
import {
  type Agent,
  type AssistantMessageEventStream,
  BackgroundTaskStore,
  type ContentPart,
  formatErrorPlain,
  isAbortError,
  type StreamEvent,
  type ToolCallRecord,
  type ToolResultRecord,
} from "agent-accelerator";
import type { ApprovalMode, Decision } from "@/lib/approvals";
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
import {
  agentNameOfId,
  launchedWorker,
  SUBAGENTS_TOOL,
  type SubAgentTracker,
} from "@/lib/subagents";
import { clipArgs, resultText } from "@/lib/tools";
import type { Approvals } from "./approvals";
import { attachmentStore } from "./attachment-store";
import { chats } from "./chats";
import { historyToChat } from "./history";
import {
  type ResearchLog,
  researchLog,
  type SavedResearch,
} from "./research-log";
import { apiKey, HOME_DIR, RUN_LIMITS } from "./subq";
import { endedWork, messageTimes, workerTimes } from "./timings";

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
  // "[validation] [subq/subq-savant-1.5]: [subq/subq-savant-1.5] unsupported ..." -> "unsupported ...": the prefixes say what the reader already knows.
  if (name === "ValidationError")
    return formatErrorPlain(err).replace(/^(\[[^\]]*\]:?\s*)+/, "");
  if (name === "BudgetExceededError")
    return `This reply reached its spending limit ($${RUN_LIMITS.maxCostUsd}) and was stopped. ${formatErrorPlain(err)}`;
  return formatErrorPlain(err);
}

interface Run {
  /** The user message that started the run. A wake-up has none. */
  message?: UserMessage;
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
  /** When this turn began (its model request went out); the time the reply shows is measured from here. */
  startedAt: number;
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
  startedAt: Date.now(),
});

export class Conversation {
  readonly id: string;
  private readonly agent: Agent;
  private readonly listeners = new Set<Listener>();
  /** Replies being written right now, by message id: what a late joiner needs to catch up. */
  private readonly live = new Map<string, LiveReply>();
  private pending: PendingMessage[] = [];
  /** Pending user steers that have not been injected yet, oldest first (with abort handles for `stop()`). */
  private steers: { id: string; abort: () => void }[] = [];
  private contextUsed: number | null = null;
  /** For the idle sweeper. */
  lastActive = Date.now();
  /** Set by `close()`: a run that is still winding down must not touch the closed agent, the listeners or the chat index. */
  private closed = false;

  /** The tasks of several runs whose total time was already sent, by the id the SDK gives them (that of their first run). */
  private readonly workAnnounced = new Set<string>();

  constructor(
    id: string,
    agent: Agent,
    // The chat list this conversation records itself in (tests pass their own, so they never touch the real one).
    private readonly index: Pick<
      typeof chats,
      "recordMessage" | "touch"
    > = chats,
    // Present when this chat can do deep research (the Main Agent was given the Research Agent): `reset` starts the helper numbering over when a research begins.
    private readonly research?: {
      reset(): void;
      stop?(): void;
      enable?(on: boolean): void;
    },
    // Where what a research did is kept, so a reloaded chat can still show it (tests pass their own).
    private readonly log: Pick<ResearchLog, "load" | "save"> = researchLog,
    // The project this chat belongs to (its file tools were given to the agent): recorded with the chat the first time something is said in it.
    private readonly projectId?: string,
    // What the file tools of that project ask through before they change anything: its questions go to the page from here.
    private readonly approvals?: Approvals,
    // The Main Agent's sub agents report to this tracker; a background sub agent that settles is released through it.
    private readonly subagents?: SubAgentTracker,
    // Where the SDK keeps the saved sessions (its records of what the background workers did live there); tests pass their own.
    private readonly sessionsDir: string = path.join(HOME_DIR, "sessions"),
  ) {
    this.id = id;
    this.agent = agent;
    // A wake-up: background sub agents settled while nobody was talking, and the Main Agent answers them by itself. It is a reply of its own, with no question above it.
    this.agent.onWake((stream) => {
      setTimeout(() => this.pushState(), 0);
      void this.follow(stream, { deliver: "now" });
    });
    approvals?.listen({
      onAsk: (approval) => this.emit({ t: "approval", approval }),
      onDone: (id, decision) => this.emit({ t: "approval_done", id, decision }),
    });
  }

  // Busy for the sweep and the sidebar: a sub agent still working in the background counts (closing the chat would cancel it).
  get busy(): boolean {
    return this.agent.isBusy || [...this.parked.values()].some((p) => !p.done);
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
      times: messageTimes(this.agent.context.messages, this.agent.runMarks),
      workerTime: (callId) => this.workerTime(callId),
      addImage: attachmentStore.add,
    });
    // A background sub agent's (or research's) call: still at work, or answered since (the saved history has its launch, not its answer).
    for (const message of messages)
      if (message.role === "assistant" && message.tools) {
        const working = message.tools.find(
          (call) => this.parked.get(call.id)?.done === false,
        );
        const parked = working ? this.parked.get(working.id) : undefined;
        if (parked) {
          // What it has done so far, for a page that opens in the middle.
          if (parked.reply.research.length > 0)
            message.research = parked.reply.research;
          if (Object.keys(parked.reply.researchLive).length > 0)
            message.researchLive = parked.reply.researchLive;
        }
        message.tools = message.tools.map((call) => {
          if (this.parked.get(call.id)?.done === false) {
            // Its launch line is not an answer, and the ~2 ms the launch call took is not how long the work took: nothing to show until it settles.
            const { result: _launch, durationMs: _took, ...rest } = call;
            return { ...rest, status: "running" };
          }
          const settled = this.settledCalls.get(call.id);
          return settled &&
            (call.name === SUBAGENTS_TOOL || call.name === RESEARCH_TOOL)
            ? {
                ...call,
                status: settled.status,
                result: settled.text,
                durationMs: settled.durationMs,
              }
            : call;
        });
      }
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
      approvals: this.approvals?.pending() ?? [],
      approvalMode: this.approvals?.gate.mode ?? "manual",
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

  // The Main Agent knows of deep research only while it is wanted (its tool is not in the list the model is given otherwise): the switch on a message offers it. It is taken away
  // again by the next message sent without the switch, unless the agent is busy (that run keeps the tools it started with) or a research is still working (it may be steered).
  private offerResearch(wanted: boolean): void {
    if (!this.research?.enable) return;
    if (wanted) this.research.enable(true);
    else if (!this.agent.isBusy && !this.researchWorking())
      this.research.enable(false);
  }

  // A research started in the background has not settled yet.
  private researchWorking(): boolean {
    for (const [callId, parked] of this.parked)
      if (
        !parked.done &&
        parked.reply.tools.some(
          (t) => t.id === callId && t.name === RESEARCH_TOOL,
        )
      )
        return true;
    return false;
  }

  /**
   * Accepts a message. Idle: starts a reply. Busy: `steer` (default) joins the reply being written at its next step, `queue` runs after it, `interrupt` stops it and runs this next.
   * Returns at once; the reply arrives as events. In: the typed text, the prompt built from it and the files, out: what was done with it.
   */
  send(input: SendInput): SendMode {
    this.lastActive = Date.now();
    this.noteInIndex(() =>
      input.retry
        ? this.index.touch(this.id)
        : this.index.recordMessage(
            this.id,
            input.text,
            input.attachments,
            this.projectId,
          ),
    );
    const mode: SendMode = this.agent.isBusy
      ? input.mode && input.mode !== "ask"
        ? input.mode
        : "steer"
      : "ask";
    this.offerResearch(Boolean(input.research));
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
      const ac = new AbortController();
      this.steers.push({ id: message.id, abort: () => ac.abort() });
      this.agent.steer(input.prompt, { signal: ac.signal }).then(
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
      const extraContext =
        input.research && this.research
          ? { additionalContext: RESEARCH_ON_CONTEXT }
          : {};
      let stream: AssistantMessageEventStream;
      try {
        stream = this.agent.stream(
          input.prompt,
          mode === "ask" ? extraContext : { enqueue: mode, ...extraContext },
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
    // A question nobody will answer now must not keep a tool waiting.
    this.approvals?.declineAll();
    // Un-injected steers should not start unstreamed runs after Stop is pressed.
    for (const s of this.steers) s.abort();
    if (this.agent.isBusy) this.agent.interrupt();
    // Stop means stop: the sub agents still working in the background are cancelled too (each settles as stopped).
    for (const parked of this.parked.values())
      if (!parked.done) parked.stopping = true;
    for (const worker of this.agent.workers.list())
      if (worker.busy)
        this.agent.workers
          .cancel(worker.id, "Stopped by the person")
          .catch(() => {});
    // A research's helpers run under its Research Agent, not under this agent: they are cancelled through it.
    this.research?.stop?.();
  }

  /** The person answered a question; false when it is not open any more (answered elsewhere, or the run ended). */
  answerApproval(id: string, decision: Decision): boolean {
    return this.approvals?.answer(id, decision) ?? false;
  }

  /** Lets edits go ahead without asking (`accept-edits`), or asks for every change again (`manual`). Deleting always asks. Tells every page. */
  setApprovalMode(mode: ApprovalMode): void {
    if (!this.approvals) return;
    this.approvals.gate.mode = mode;
    this.emit({ t: "approval_mode", mode });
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
    this.steers = this.steers.filter((s) => s.id !== message.id);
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
    const reply = (): string => {
      if (id === null) {
        id = this.beginReply(run);
        const first = this.live.get(id);
        if (first) first.startedAt = begun;
      }
      return id;
    };
    const begun = Date.now();
    try {
      for await (const event of stream) {
        const moved = this.onStream(event, reply());
        // The text that follows a tool turn or a taken steer is a new message, timed from its own start (`newLiveReply`).
        if (moved) id = moved;
      }
      const res = await stream.result();
      const reason = res.finishReason;
      this.endReply(reply(), {
        status: "done",
        // `stop` is the normal end; anything else (length, max_turns, content_filter...) is worth a note under the reply.
        ...(reason && reason !== "stop" ? { finishReason: reason } : {}),
      });
    } catch (err) {
      if (isAbortError(err)) this.endReply(reply(), { status: "stopped" });
      else this.endReply(reply(), { status: "error", error: describe(err) });
    } finally {
      // If this run ended a task that took several runs (the wake run that wrote a research's report), say how long the whole of it took.
      this.announceWork(id);
      // A step whose call never came (the run was stopped first) has nowhere to go.
      this.earlySteps.length = 0;
      // The last model call of a run has no tool step after it, so its tokens reach the totals only now.
      this.pushMetrics();
      this.noteInIndex(() => this.index.touch(this.id));
      setTimeout(() => this.pushState(), 0);
    }
  }

  // The SDK keeps the whole time of a task over its runs (`timing.work`: a research started by a 2.5 s run and finished by the run that wrote its report took 7 minutes). It is final only
  // when the run that ends the task is over, so it is asked for there, once per task, and goes to the reply that ended it: the footer says "Worked for 6m 52s" instead of one turn's time.
  private announceWork(replyId: string | null): void {
    if (replyId === null || this.closed) return;
    const work = endedWork(this.agent.runMarks);
    if (!work || this.workAnnounced.has(work.id)) return;
    this.workAnnounced.add(work.id);
    this.emit({ t: "work", id: replyId, ms: work.ms });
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
        return this.steerTaken(id, event.injectedPrompt);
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
      // A research started in the background: its call has ended, its row has not (`parked`).
      if (call && !this.parked.has(call.id)) return [id, reply, call];
    }
    for (const [callId, parked] of this.parked) {
      if (parked.done) continue;
      const call = parked.reply.tools.find(
        (t) => t.id === callId && t.name === RESEARCH_TOOL,
      );
      if (call) return [parked.replyId, parked.reply, call];
    }
    return undefined;
  }

  /** The Research Agent or one of its helpers started or finished a step: it is shown under the research call that is running (a row with the same id is updated in place). */
  researchActivity(activity: ResearchActivity): void {
    const found = this.runningResearch();
    if (!found) return;
    const [id, reply, call] = found;
    // What the stop cut off is stopped, whenever its failure arrives.
    if (this.parked.get(call.id)?.stopping && activity.status === "error")
      activity = { ...activity, status: "stopped" };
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

  /**
   * A sub agent of the Main Agent (not of a research) started or finished a step: it is shown inside the row of the `subagents` call that was sending it to work (`activity.call`), which
   * is running now. A step whose call is not running (a very early one that beat the call's own announcement, or a late one after a stop) is dropped.
   */
  subAgentStep(activity: ResearchActivity): void {
    if (!activity.call) return;
    // A step can beat the announcement of its own call (the sub agent's first search is made while the hub is still being told the call started): it waits for it.
    if (!this.routeStep(activity) && this.earlySteps.length < 200)
      this.earlySteps.push(activity);
  }

  // Steps that arrived before the call that owns them was announced, in the order they came.
  private earlySteps: ResearchActivity[] = [];

  // Background sub agents (SDK 1.5.0): the `subagents` call that started one has ended, but its row is still at work. Kept here, with the reply that made the call, until the sub agent settles.
  // (Kept after it settles, for the steps the stop still sends: see routeStep.)
  private parked = new Map<
    string,
    {
      replyId: string;
      reply: LiveReply;
      name: string;
      done: boolean;
      /** The person pressed Stop: what this sub agent does now is stopped, not failed. */
      stopping: boolean;
      /** When it was sent to work: the time its row shows is measured from here to its answer. */
      startedAt: number;
    }
  >();
  // What each settled background sub agent answered, by its call: a page that joins later reads it from here (the saved history still has the launch's answer).
  private settledCalls = new Map<
    string,
    {
      status: "done" | "error" | "stopped";
      text: string;
      durationMs: number;
    }
  >();

  // How long each background worker took, by its call, read from the SDK's saved task records (the page that reloads has no clock of its own). A finished record never changes, so it is
  // read once; a call with no record is not looked for again.
  private readonly workedMs = new Map<string, number>();
  private readonly noRecord = new Set<string>();
  private workerTime(callId: string): number | undefined {
    const known = this.workedMs.get(callId);
    if (known !== undefined || this.noRecord.has(callId)) return known;
    try {
      const store = BackgroundTaskStore.forSession(
        this.sessionsDir,
        this.agent.sessionId,
      );
      for (const [id, ms] of workerTimes(store.list()))
        this.workedMs.set(id, ms);
    } catch {
      // No saved records (a stateless agent, an unreadable folder): the row simply shows no time.
    }
    const found = this.workedMs.get(callId);
    if (found === undefined) this.noRecord.add(callId);
    return found;
  }

  // Waits, in the background, for the sub agent that a call started, and reports it when it settles. Nothing here blocks the conversation.
  private watchWorker(
    callId: string,
    workerId: string,
    replyId: string,
    reply: LiveReply,
  ): void {
    this.parked.set(callId, {
      replyId,
      reply,
      name: agentNameOfId(workerId),
      done: false,
      stopping: false,
      startedAt: Date.now(),
    });
    this.agent.workers.wait(workerId).then(
      (done) => this.settleWorker(callId, done.error, done.text),
      (err) => this.settleWorker(callId, describe(err)),
    );
  }

  // A background sub agent has settled: its row gets its answer, its steps are saved, and its name is free again.
  private settleWorker(
    callId: string,
    error: string | undefined,
    text = "",
  ): void {
    const parked = this.parked.get(callId);
    if (!parked || parked.done) return;
    parked.done = true;
    this.subagents?.settled(callId, parked.name);
    const status: "done" | "error" | "stopped" = parked.stopping
      ? "stopped"
      : error
        ? "error"
        : "done";
    const answer = error ?? text;
    // A stop ends what the sub agent was doing: its unfinished steps are stopped, not failed (the search it was in was cut off).
    const isResearch =
      parked.reply.tools.find((t) => t.id === callId)?.name === RESEARCH_TOOL;
    // A research's rows have no call id (the call's rows are the ones without one); a sub agent's carry it.
    const ownRow = (row: ResearchActivity) =>
      isResearch ? !row.call : row.call === callId;
    if (status !== "done")
      for (const row of parked.reply.research)
        if (ownRow(row) && row.status === "running") {
          const next = { ...row, status: "stopped" as const };
          parked.reply.research[parked.reply.research.indexOf(row)] = next;
          this.emit({ t: "research", id: parked.replyId, activity: next });
        }
    // Nothing is being said any more by this call's agents: what they said as they went is replaced by the answer.
    const ownKeys = isResearch
      ? Object.keys(parked.reply.researchLive)
      : [callId].filter((key) => parked.reply.researchLive[key]);
    for (const key of ownKeys) {
      delete parked.reply.researchLive[key];
      this.emit({ t: "research_live", id: parked.replyId, key, live: null });
    }
    this.persistResearch(parked.reply);
    // The row's time is how long the WHOLE work took (a research: minutes), not the launch call's own few milliseconds.
    const durationMs = Math.max(0, Date.now() - parked.startedAt);
    this.settledCalls.set(callId, { status, text: answer, durationMs });
    this.emit({
      t: "subagent_done",
      callId,
      replyId: parked.replyId,
      status,
      text: answer,
      durationMs,
    });
    setTimeout(() => this.pushState(), 0);
  }

  // Puts a step in the live reply whose `subagents` call it belongs to; false when no such call is running (yet).
  private routeStep(activity: ResearchActivity): boolean {
    // A background sub agent whose call has ended: its steps go to the reply that made the call.
    const parked = this.parked.get(activity.call ?? "");
    if (parked) {
      // What the stop cut off is stopped, whenever its failure arrives.
      if (parked.stopping && activity.status === "error")
        activity = { ...activity, status: "stopped" };
      const at = parked.reply.research.findIndex((a) => a.id === activity.id);
      if (at >= 0) parked.reply.research[at] = activity;
      else parked.reply.research.push(activity);
      this.emit({ t: "research", id: parked.replyId, activity });
      return true;
    }
    for (const [id, reply] of this.live) {
      if (
        !reply.tools.some(
          (t) => t.id === activity.call && t.status === "running",
        )
      )
        continue;
      const at = reply.research.findIndex((a) => a.id === activity.id);
      if (at >= 0) reply.research[at] = activity;
      else reply.research.push(activity);
      this.emit({ t: "research", id, activity });
      return true;
    }
    return false;
  }

  // The live reply with this `subagents` call still running, and the reply's id: where the words of that call's sub agent go.
  private runningSubAgentCall(callId: string): [string, LiveReply] | undefined {
    const parked = this.parked.get(callId);
    if (parked) return [parked.replyId, parked.reply];
    for (const [id, reply] of this.live)
      if (
        reply.tools.some(
          (t) =>
            t.id === callId &&
            t.name === SUBAGENTS_TOOL &&
            t.status === "running",
        )
      )
        return [id, reply];
    return undefined;
  }

  // What running agents of a research are saying changes many times a second: the newest of each is sent at most this often.
  private pendingLive = new Set<string>();
  private liveTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * An agent of the running research (a helper, by the id of its start row, or the Research Agent, by the research call's id) said more. The latest is kept for anyone who joins, and
   * sent on at a gentle pace. Anything else (a follow-up to a helper, a research that has ended) is ignored.
   */
  researchLive(key: string, live: ResearchLive): void {
    // The words of one of the Main Agent's own sub agents, by the id of the call that is sending it to work.
    const sub = this.runningSubAgentCall(key);
    if (sub) {
      sub[1].researchLive[key] = live;
      this.pendingLive.add(key);
      this.liveTimer ??= setTimeout(() => this.flushLive(), LIVE_MS);
      this.liveTimer.unref?.();
      return;
    }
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
    const replies = new Map<string, LiveReply>(this.live);
    for (const parked of this.parked.values())
      if (!parked.done) replies.set(parked.replyId, parked.reply);
    for (const [id, reply] of replies)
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
      // Only a research that STARTS begins from nothing. A call made while one is still working is not a start: it is a steer (the call with the research's `id`) or is refused (one research at a
      // time), and resetting then wipes what the running one stands on (its lead, its helper names and budgets): the lead's `wait_for_helpers` could no longer find it, and answered "The helpers
      // could not be waited for" in a real chat where the person had asked for more while it worked.
      if (!this.researchWorking()) this.research?.reset();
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
    // Steps of these calls' sub agents that were made before the calls were announced are shown now, right after the announcement, in the order they were made.
    if (this.earlySteps.length > 0) {
      const waiting = this.earlySteps.splice(0);
      for (const step of waiting)
        if (!this.routeStep(step)) this.earlySteps.push(step);
    }
  }

  // The tools finished: each call gets its result (or its error), and the page is told.
  private finishTools(id: string, answers: ToolResultRecord[]): void {
    const reply = this.live.get(id);
    if (!reply || answers.length === 0) return;
    // A sub agent started in the background is still at work: its row stays running until it settles (`watchWorker`), so its answer is not a result yet.
    const results = answers.filter((r) => {
      const call = reply.tools.find((t) => t.id === r.id);
      const worker =
        call?.name === SUBAGENTS_TOOL || call?.name === RESEARCH_TOOL
          ? launchedWorker(r.result)
          : undefined;
      if (worker === undefined) return true;
      this.watchWorker(r.id, worker, id, reply);
      return false;
    });
    if (results.length === 0) return;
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
    // A sub agent that has answered has said all it will: what it said as it went is replaced by its reply.
    for (const r of out) {
      if (
        reply.tools.find((t) => t.id === r.id)?.name === SUBAGENTS_TOOL &&
        reply.researchLive[r.id]
      ) {
        delete reply.researchLive[r.id];
        this.emit({ t: "research_live", id, key: r.id, live: null });
      }
    }
    // A research or a sub agent that has ended is saved now, with every step, so it can be read again later.
    if (
      out.some((r) => {
        const name = reply.tools.find((t) => t.id === r.id)?.name;
        return name === RESEARCH_TOOL || name === SUBAGENTS_TOOL;
      })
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

  // Keeps the steps this reply's calls made (running ones are kept as stopped), each under the id of its call: a research's, and each sub agent's of the Main Agent.
  private persistResearch(reply: LiveReply): void {
    let saved = false;
    for (const call of reply.tools) {
      const rows =
        call.name === RESEARCH_TOOL
          ? reply.research.filter((a) => !a.call)
          : call.name === SUBAGENTS_TOOL
            ? reply.research.filter((a) => a.call === call.id)
            : [];
      if (rows.length === 0) continue;
      this.log.save(this.id, call.id, rows);
      saved = true;
    }
    if (saved) this.saved = undefined;
  }

  // Ends this reply and starts the next one in the same run; in: the reply that just finished its turn, out: the id of the new one.
  private continueReply(currentId: string): string {
    this.endReply(currentId, { status: "done" });
    const next = nid("a");
    this.live.set(next, newLiveReply());
    this.emit({ t: "assistant_start", id: next });
    return next;
  }

  private steerTaken(
    currentId: string,
    injectedPrompt?: string,
  ): string | undefined {
    // Background worker completions inject via steerInto too; ignore them so they never consume a waiting user steer.
    if (
      injectedPrompt &&
      /^\[worker [^\]]+\] (replied|failed):/.test(injectedPrompt)
    )
      return undefined;
    const steer = this.steers.shift();
    const item = steer ? this.removePending(steer.id) : undefined;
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
    if (run.deliver === "onStart" && run.message) {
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
    // Every turn says how long it took (the footer of a reply that has words), measured from its own start.
    const durationMs =
      end.durationMs ?? (live ? Date.now() - live.startedAt : undefined);
    this.emit({
      t: "assistant_end",
      id,
      ...end,
      ...(durationMs === undefined ? {} : { durationMs }),
    });
  }

  // ---------------------------------------------------------------- lifetime

  /** Lets go of the agent (and its session folder lock). The saved conversation stays; opening it again resumes it. */
  /** Tells everyone watching that this conversation was deleted, so their tabs move on to a blank chat. */
  announceDeleted(): void {
    this.emit({ t: "deleted" });
  }

  close(): void {
    this.approvals?.declineAll();
    this.parked.clear();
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
