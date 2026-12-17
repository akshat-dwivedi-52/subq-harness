"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { ApprovalInfo, ApprovalMode, Decision } from "@/lib/approvals";
import { isConversationId } from "@/lib/chats";
import { isProjectId, type Project } from "@/lib/projects";
import type {
  AssistantMessage,
  ChatMessage,
  ChatSummary,
  ContextMeter,
  Metrics,
  PendingMessage,
  SendMode,
  ServerEvent,
} from "@/lib/protocol";
import { RESEARCH_TOOL } from "@/lib/research";
import { settleStopped } from "@/lib/settle";
import { useChatList } from "./useChatList";
import { useProjects } from "./useProjects";

/** Where this browser remembers which conversation it is showing. */
const STORAGE_KEY = "subq.conversation";
// The project the person is working in (a folder the Main Agent may use), remembered like the open chat.
const PROJECT_KEY = "subq.project";

export interface ChatState {
  /** The first snapshot arrived: until then the page shows nothing instead of flashing the empty state over a saved conversation. */
  ready: boolean;
  /** The live channel to the server is open. */
  online: boolean;
  conversationId: string | null;
  messages: ChatMessage[];
  pending: PendingMessage[];
  busy: boolean;
  metrics: Metrics | null;
  context: ContextMeter;
  /** False when the server has no SUBQ_API_KEY. */
  configured: boolean;
  /** True when deep research can run (the server has a TinyFish key). */
  researchReady: boolean;
  /** Questions a tool is waiting on (it wants to change something), and whether edits go ahead without asking. */
  approvals: ApprovalInfo[];
  approvalMode: ApprovalMode;
  /** A failed action (the server refused a message, it is unreachable), shown under the prompt box until dismissed. */
  error: string | null;
  /** Text for the prompt box to show (a suggestion was clicked); `n` changes every time so the same text can be asked for twice. */
  draft: { n: number; text: string };
}

const EMPTY_CONTEXT: ContextMeter = { used: null, window: null };

const initial: ChatState = {
  ready: false,
  online: false,
  conversationId: null,
  messages: [],
  pending: [],
  busy: false,
  metrics: null,
  context: EMPTY_CONTEXT,
  configured: true,
  researchReady: false,
  approvals: [],
  approvalMode: "manual",
  error: null,
  draft: { n: 0, text: "" },
};

// `at`: when the browser received the event (set where it arrives, so the reducer stays pure). Only the reasoning timer reads it.
type Stamped = { at?: number };
type Action =
  | (ServerEvent & Stamped)
  | { t: "open"; conversationId: string }
  | { t: "online"; online: boolean }
  | { t: "error"; message: string | null }
  | { t: "draft"; text: string }
  | { t: "dismiss"; id: string };

// Applies the change to one assistant message; the message is nearly always the last one, so the search starts from the end.
function patchReply(
  messages: ChatMessage[],
  id: string,
  change: (reply: AssistantMessage) => AssistantMessage,
): ChatMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === "assistant" && message.id === id) {
      const next = messages.slice();
      next[i] = change(message);
      return next;
    }
  }
  return messages;
}

// The reply that owns something (a call, a research's rows), when the server names it by its id, or by what it owns: after a reload the same reply has another id (it comes from the
// saved history), but its calls keep theirs.
function patchOwner(
  messages: ChatMessage[],
  replyId: string,
  owns: (reply: AssistantMessage) => boolean,
  change: (reply: AssistantMessage) => AssistantMessage,
): ChatMessage[] {
  const byReply = patchReply(messages, replyId, change);
  if (byReply !== messages) return byReply;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === "assistant" && owns(message)) {
      const next = messages.slice();
      next[i] = change(message);
      return next;
    }
  }
  return messages;
}

function reduce(state: ChatState, action: Action): ChatState {
  switch (action.t) {
    case "open":
      // A different conversation: forget everything about the old one until its snapshot arrives.
      return {
        ...initial,
        conversationId: action.conversationId,
        draft: state.draft,
      };
    case "online":
      return { ...state, online: action.online };
    case "error":
      return { ...state, error: action.message };
    case "draft":
      return { ...state, draft: { n: state.draft.n + 1, text: action.text } };
    case "dismiss":
      return {
        ...state,
        messages: state.messages.filter((m) => m.id !== action.id),
      };
    case "snapshot":
      return {
        ...state,
        ready: true,
        messages: action.messages,
        pending: action.pending,
        busy: action.busy,
        metrics: action.metrics,
        context: action.context,
        configured: action.configured,
        researchReady: action.researchReady,
        approvals: action.approvals,
        approvalMode: action.approvalMode,
      };
    case "approval":
      return {
        ...state,
        approvals: state.approvals.some((a) => a.id === action.approval.id)
          ? state.approvals
          : [...state.approvals, action.approval],
      };
    case "approval_done":
      return {
        ...state,
        approvals: state.approvals.filter((a) => a.id !== action.id),
      };
    case "approval_mode":
      return { ...state, approvalMode: action.mode };
    case "subagent_done":
      // A background sub agent answered: its row (in the reply that made the call) gets the answer and stops being at work.
      return {
        ...state,
        messages: patchOwner(
          state.messages,
          action.replyId,
          (m) => m.tools?.some((t) => t.id === action.callId) ?? false,
          (reply) => ({
            ...reply,
            tools: reply.tools?.map((call) =>
              call.id === action.callId
                ? {
                    ...call,
                    status: action.status,
                    result: action.text,
                    durationMs: action.durationMs,
                  }
                : call,
            ),
          }),
        ),
      };
    case "user":
      return {
        ...state,
        messages: state.messages.some((m) => m.id === action.message.id)
          ? state.messages
          : [...state.messages, action.message],
        pending: state.pending.filter((p) => p.id !== action.message.id),
      };
    case "pending":
      return { ...state, pending: [...state.pending, action.message] };
    case "pending_gone":
      return {
        ...state,
        pending: state.pending.filter((p) => p.id !== action.id),
      };
    case "assistant_start":
      return {
        ...state,
        messages: [
          ...state.messages,
          {
            role: "assistant",
            id: action.id,
            text: "",
            thinking: "",
            status: "streaming",
          },
        ],
      };
    case "text":
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          text: r.text + action.delta,
          // The answer beginning is the end of the thinking.
          thinkingEndedAt:
            r.thinkingStartedAt === undefined
              ? r.thinkingEndedAt
              : (r.thinkingEndedAt ?? action.at),
        })),
      };
    case "thinking":
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          thinking: r.thinking + action.delta,
          thinkingStartedAt: r.thinkingStartedAt ?? action.at,
        })),
      };
    case "thinking_hidden":
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          thinkingHidden: true,
        })),
      };
    case "research":
      return {
        ...state,
        messages: patchOwner(
          state.messages,
          action.id,
          // a sub agent's step names its call; a research's rows belong to the research call that is running
          (m) =>
            action.activity.call
              ? (m.tools?.some((t) => t.id === action.activity.call) ?? false)
              : (m.tools?.some(
                  (t) => t.name === RESEARCH_TOOL && t.status === "running",
                ) ?? false),
          (r) => {
            const rows = r.research ?? [];
            const at = rows.findIndex((a) => a.id === action.activity.id);
            return {
              ...r,
              research:
                at >= 0
                  ? rows.map((a, i) => (i === at ? action.activity : a))
                  : [...rows, action.activity],
            };
          },
        ),
      };
    case "research_live":
      return {
        ...state,
        messages: patchOwner(
          state.messages,
          action.id,
          (m) =>
            (m.tools?.some((t) => t.id === action.key) ?? false) ||
            (m.research?.some((a) => a.id === action.key) ?? false),
          (r) => {
            const next = { ...(r.researchLive ?? {}) };
            if (action.live) next[action.key] = action.live;
            else delete next[action.key];
            return {
              ...r,
              researchLive: Object.keys(next).length > 0 ? next : undefined,
            };
          },
        ),
      };
    case "tool_start":
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          tools: [
            ...(r.tools ?? []),
            ...action.calls.map((call) => ({
              ...call,
              status: "running" as const,
            })),
          ],
          // Asking for a tool is the end of the thinking.
          thinkingEndedAt:
            r.thinkingStartedAt === undefined
              ? r.thinkingEndedAt
              : (r.thinkingEndedAt ?? action.at),
        })),
      };
    case "tool_end":
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          tools: (r.tools ?? []).map((call) => {
            const result = action.results.find((x) => x.id === call.id);
            return result
              ? {
                  ...call,
                  status: result.isError
                    ? ("error" as const)
                    : ("done" as const),
                  result: result.result,
                  durationMs: result.durationMs,
                }
              : call;
          }),
        })),
      };
    case "assistant_end":
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          status: action.status,
          finishReason: action.finishReason,
          error: action.error,
          durationMs: action.durationMs,
          thinkingEndedAt:
            r.thinkingStartedAt === undefined
              ? r.thinkingEndedAt
              : (r.thinkingEndedAt ?? action.at),
          // A reply that was stopped or failed leaves no tool "running" (nothing will ever finish it): the call and the research steps under it are settled as stopped.
          ...(action.status === "done" ? {} : settleStopped(r)),
          // Nobody is saying anything once the reply is over.
          researchLive: undefined,
        })),
      };
    case "work":
      // The task that ended with this reply took this long in all: its footer says so instead of the one turn's time.
      return {
        ...state,
        messages: patchReply(state.messages, action.id, (r) => ({
          ...r,
          workMs: action.ms,
        })),
      };
    case "metrics":
      // The totals trail the context by a moment inside a run, so a missing `metrics` means "not counted yet", not "reset".
      return {
        ...state,
        metrics: action.metrics ?? state.metrics,
        context: action.context,
      };
    case "state":
      return { ...state, busy: action.busy };
    case "deleted":
      return state;
  }
}

interface ChatApi {
  state: ChatState;
  /** Sends a message; out: whether the server accepted it (on false, `state.error` says why). */
  send: (
    text: string,
    files: File[],
    mode?: SendMode,
    options?: { research?: boolean },
  ) => Promise<boolean>;
  /** Stops the reply being written. */
  stop: () => void;
  /** Answers a question a tool asked before changing something. */
  answerApproval: (id: string, decision: Decision) => Promise<void>;
  /** Lets edits go ahead without asking (`accept-edits`), or asks for every change (`manual`). Deleting always asks. */
  setApprovalMode: (mode: ApprovalMode) => Promise<void>;
  /** Starts a fresh conversation (the old one stays saved on the server). It belongs to the project that is selected. */
  newChat: () => void;
  /** The folders the Main Agent can work in, the one selected (null: no project: plain chats, no file access), and the ways to change that. */
  projects: Project[];
  projectId: string | null;
  /** Selects a project (or none) and starts a blank chat in it: a chat keeps the project it was started in. */
  setProject: (id: string | null) => void;
  addProject: (path: string) => Promise<{ project?: Project; error?: string }>;
  removeProject: (id: string) => Promise<boolean>;
  /** The saved chats in sidebar order (pinned first, then newest first), and whether the first answer from the server has arrived. */
  chats: ChatSummary[];
  chatsReady: boolean;
  /** Shows a saved chat. A reply still being written in the chat you leave keeps going. */
  openChat: (id: string) => void;
  /** Pins or unpins a chat; out: whether the server accepted it (the list shows the change at once and goes back if not). */
  pinChat: (id: string, pinned: boolean) => Promise<boolean>;
  renameChat: (id: string, title: string) => Promise<boolean>;
  /** Deletes a chat and its saved conversation for good; deleting the open one starts a blank chat. */
  deleteChat: (id: string) => Promise<boolean>;
  /** Puts text in the prompt box. */
  prefill: (text: string) => void;
  /** After a failed reply: drops it and has the model answer the same message again (the message is not sent twice). */
  retry: (replyId: string) => Promise<void>;
  clearError: () => void;
}

const ChatContext = createContext<ChatApi | null>(null);

export function useChat(): ChatApi {
  const api = useContext(ChatContext);
  if (!api) throw new Error("useChat must be used inside <ChatProvider>");
  return api;
}

const newId = (): string => `c-${crypto.randomUUID()}`;

function rememberedConversation(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isConversationId(saved)) return saved;
    const fresh = newId();
    localStorage.setItem(STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return newId(); // storage is blocked: the conversation lasts as long as this page
  }
}

// Remembers which conversation this browser shows, so a reload comes back to it.
function remember(id: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // storage is blocked: the choice lasts as long as this page
  }
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reduce, initial);
  const [reconnects, setReconnects] = useState(0);
  const { conversationId } = state;
  // What the long-lived callbacks below must see: the conversation that is open now, not the one open when they were made.
  const openId = useRef<string | null>(null);
  useEffect(() => {
    openId.current = conversationId;
  }, [conversationId]);

  // The selected project, as state (for drawing) and as a ref (for the callbacks and the stream, which must read the current one, not the one they were made with).
  const [projectId, setProjectId] = useState<string | null>(null);
  const projectRef = useRef<string | null>(null);
  const chooseProject = useCallback((id: string | null) => {
    projectRef.current = id;
    setProjectId(id);
    try {
      if (id) localStorage.setItem(PROJECT_KEY, id);
      else localStorage.removeItem(PROJECT_KEY);
    } catch {
      // storage is blocked: the choice lasts as long as this page
    }
  }, []);
  const chatsRef = useRef<ChatSummary[]>([]);
  const projectList = useProjects();

  const newChat = useCallback(() => {
    const id = newId();
    remember(id);
    dispatch({ t: "open", conversationId: id });
  }, []);

  const openChat = useCallback(
    (id: string) => {
      if (openId.current === id || !isConversationId(id)) return;
      // A saved chat belongs to the project it was started in (unless that project was removed, in which case it lives under "No project").
      const saved = chatsRef.current.find((c) => c.id === id);
      if (saved) {
        const nextProject =
          saved.projectId &&
          (!projectList.ready ||
            projectList.projects.some((p) => p.id === saved.projectId))
            ? saved.projectId
            : null;
        chooseProject(nextProject);
      }
      remember(id);
      dispatch({ t: "open", conversationId: id });
    },
    [chooseProject, projectList.ready, projectList.projects],
  );

  // A chat was deleted: if it is the open one (here, or from another tab), move on to a blank chat. Both paths can arrive; only the first one finds it still open.
  const leaveChat = useCallback(
    (id: string) => {
      if (openId.current === id) newChat();
    },
    [newChat],
  );
  const reportError = useCallback(
    (message: string) => dispatch({ t: "error", message }),
    [],
  );
  const list = useChatList({ leaveChat, reportError });
  useEffect(() => {
    chatsRef.current = list.chats;
  }, [list.chats]);

  // A new tab or a reload: the remembered project, unless the remembered chat is a saved one (it names its own).
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PROJECT_KEY);
      if (saved && isProjectId(saved)) {
        projectRef.current = saved;
        setProjectId(saved);
      }
    } catch {
      // storage is blocked
    }
  }, []);
  useEffect(() => {
    if (!list.ready || !conversationId) return;
    const saved = list.chats.find((c) => c.id === conversationId);
    if (!saved) return;
    const targetProject =
      saved.projectId &&
      (!projectList.ready ||
        projectList.projects.some((p) => p.id === saved.projectId))
        ? saved.projectId
        : null;
    if (targetProject !== projectRef.current) chooseProject(targetProject);
  }, [
    list.ready,
    list.chats,
    conversationId,
    chooseProject,
    projectList.ready,
    projectList.projects,
  ]);
  // A selected project that no longer exists (removed in another tab): back to plain chats; reset to a blank chat only if the open one was unsaved.
  useEffect(() => {
    if (
      projectList.ready &&
      projectId &&
      !projectList.projects.some((p) => p.id === projectId)
    ) {
      chooseProject(null);
      const saved = list.chats.find((c) => c.id === openId.current);
      if (!saved) newChat();
    }
  }, [
    projectList.ready,
    projectList.projects,
    projectId,
    list.chats,
    chooseProject,
    newChat,
  ]);

  const answerApproval = useCallback(
    async (id: string, decision: Decision): Promise<void> => {
      const targetId = conversationId;
      if (!targetId) return;
      try {
        await fetch("/api/chat/approval", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: targetId, id, decision }),
        });
      } catch {
        if (openId.current === targetId)
          dispatch({
            t: "error",
            message: "Could not reach the server. Is it still running?",
          });
      }
    },
    [conversationId],
  );
  const setApprovalMode = useCallback(
    async (mode: ApprovalMode): Promise<void> => {
      const targetId = conversationId;
      if (!targetId) return;
      try {
        await fetch("/api/chat/mode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: targetId, mode }),
        });
      } catch {
        if (openId.current === targetId)
          dispatch({
            t: "error",
            message: "Could not reach the server. Is it still running?",
          });
      }
    },
    [conversationId],
  );

  const setProject = useCallback(
    (id: string | null) => {
      if (projectRef.current === id) return;
      chooseProject(id);
      // The open conversation's tools were fixed when it was made: a different project is a new conversation.
      newChat();
    },
    [chooseProject, newChat],
  );
  const removeProject = useCallback(
    async (id: string): Promise<boolean> => {
      const gone = await projectList.remove(id);
      if (gone && projectRef.current === id) {
        chooseProject(null);
        newChat();
      }
      return gone;
    },
    [projectList.remove, chooseProject, newChat],
  );
  const { refresh: refreshChats, refreshSoon } = list;

  // Which conversation to show is a browser fact (localStorage), so it is read after the first render.
  useEffect(() => {
    dispatch({ t: "open", conversationId: rememberedConversation() });
  }, []);

  // The live channel. Every event of every run of this conversation comes through here, whichever tab sent the message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reconnects` is only a request to open the connection again
  useEffect(() => {
    if (!conversationId) return;
    // A chat that is not saved yet learns its project from here (a saved one keeps its own).
    const project = projectRef.current
      ? `&projectId=${encodeURIComponent(projectRef.current)}`
      : "";
    const source = new EventSource(
      `/api/chat/events?conversationId=${encodeURIComponent(conversationId)}${project}`,
    );
    // Text arrives in many tiny pieces: they are merged and applied once per animation frame, so a fast reply does not re-render the message hundreds of times a second.
    const buffer = new Map<
      string,
      Extract<ServerEvent, { t: "text" | "thinking" }> & Stamped
    >();
    let frame = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      frame = 0;
      for (const event of buffer.values()) dispatch(event);
      buffer.clear();
    };

    source.onopen = () => dispatch({ t: "online", online: true });
    source.onerror = () => {
      dispatch({ t: "online", online: false });
      // The browser reconnects by itself after a dropped connection, but gives up on an HTTP error: try again ourselves.
      if (source.readyState === EventSource.CLOSED)
        retry = setTimeout(() => setReconnects((n) => n + 1), 2000);
    };
    source.onmessage = (message: MessageEvent<string>) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(message.data) as ServerEvent;
      } catch {
        return;
      }
      if (event.t === "text" || event.t === "thinking") {
        const key = `${event.t}:${event.id}`;
        const earlier = buffer.get(key);
        // A merged piece keeps the time its first part arrived.
        buffer.set(
          key,
          earlier
            ? { ...earlier, delta: earlier.delta + event.delta }
            : { ...event, at: Date.now() },
        );
        if (!frame) frame = requestAnimationFrame(flush);
        return;
      }
      // Anything else keeps its place in line: the text before it is applied first.
      if (frame) {
        cancelAnimationFrame(frame);
        flush();
      }
      if (event.t === "deleted") {
        leaveChat(conversationId);
        void refreshChats();
        return;
      }
      dispatch({ ...event, at: Date.now() });
      // A reply ending moves its chat to the top of the list (and lets its dot go out).
      if (event.t === "assistant_end") refreshSoon();
    };
    return () => {
      source.close();
      if (frame) cancelAnimationFrame(frame);
      if (retry) clearTimeout(retry);
    };
  }, [conversationId, reconnects, leaveChat, refreshChats, refreshSoon]);

  const send = useCallback(
    async (
      text: string,
      files: File[],
      mode?: SendMode,
      options?: { research?: boolean },
    ): Promise<boolean> => {
      const targetId = conversationId;
      if (!targetId) return false;
      const form = new FormData();
      form.set("conversationId", targetId);
      if (projectRef.current) form.set("projectId", projectRef.current);
      form.set("text", text);
      if (mode) form.set("mode", mode);
      if (options?.research) form.set("research", "1");
      for (const file of files) form.append("files", file);
      try {
        const res = await fetch("/api/chat", { method: "POST", body: form });
        if (openId.current !== targetId) return res.ok;
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          dispatch({
            t: "error",
            message: body?.error ?? `The server answered ${res.status}.`,
          });
          return false;
        }
        dispatch({ t: "error", message: null });
        refreshSoon(); // the first message creates the chat: it appears in the sidebar now
        return true;
      } catch {
        if (openId.current === targetId)
          dispatch({
            t: "error",
            message: "Could not reach the server. Is it still running?",
          });
        return false;
      }
    },
    [conversationId, refreshSoon],
  );

  const stop = useCallback(() => {
    const targetId = conversationId;
    if (!targetId) return;
    void fetch("/api/chat/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: targetId }),
    }).catch(() => {
      if (openId.current === targetId)
        dispatch({ t: "error", message: "Could not reach the server." });
    });
  }, [conversationId]);

  const prefill = useCallback(
    (text: string) => dispatch({ t: "draft", text }),
    [],
  );
  const clearError = useCallback(
    () => dispatch({ t: "error", message: null }),
    [],
  );

  const retry = useCallback(
    async (replyId: string) => {
      const targetId = conversationId;
      if (!targetId) return;
      const form = new FormData();
      form.set("conversationId", targetId);
      form.set("retry", "1");
      try {
        const res = await fetch("/api/chat", { method: "POST", body: form });
        if (openId.current !== targetId) return;
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          dispatch({
            t: "error",
            message: body?.error ?? `The server answered ${res.status}.`,
          });
          return;
        }
        dispatch({ t: "dismiss", id: replyId });
      } catch {
        if (openId.current === targetId)
          dispatch({
            t: "error",
            message: "Could not reach the server. Is it still running?",
          });
      }
    },
    [conversationId],
  );

  return (
    <ChatContext.Provider
      value={{
        state,
        send,
        stop,
        newChat,
        answerApproval,
        setApprovalMode,
        projects: projectList.projects,
        projectId,
        setProject,
        addProject: projectList.add,
        removeProject,
        chats: list.chats,
        chatsReady: list.ready,
        openChat,
        pinChat: list.pin,
        renameChat: list.rename,
        deleteChat: list.remove,
        prefill,
        retry,
        clearError,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
}
