"use client";

import {
  ArrowDown,
  FileText,
  Image as ImageIcon,
  KeyRound,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AssistantMessage,
  AttachmentInfo,
  ChatMessage,
  UserMessage,
} from "@/lib/protocol";
import { groupReplies } from "@/lib/reply-groups";
import ApprovalCard from "./ApprovalCard";
import AttachmentThumbs, { type Thumb } from "./AttachmentThumbs";
import { useChat } from "./ChatProvider";
import EmptyState from "./EmptyState";
import Reply from "./Reply";

// The input box sits 40px above the bottom edge; the fade above it is 120px (--input-fade in theme.css).
const BOX_OFFSET = 40;
const FADE = 120;

const Chips = ({ attachments }: { attachments: AttachmentInfo[] }) => (
  <div className="user-chips">
    {attachments.map((file, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be attached twice; the list never reorders
      <span className="chip" key={`${file.name}:${i}`} title={file.name}>
        {file.kind === "image" ? (
          <ImageIcon size={14} strokeWidth={1.75} />
        ) : (
          <FileText size={14} strokeWidth={1.75} />
        )}
        <span>{file.name}</span>
      </span>
    ))}
  </div>
);

const UserRow = ({
  message,
}: {
  message: Pick<UserMessage, "text" | "attachments">;
}) => {
  // Pictures the screen can fetch are tiles above the bubble; every other attachment stays a name chip under it.
  const thumbs: Thumb[] = message.attachments.flatMap((a) =>
    a.kind === "image" && a.src ? [{ name: a.name, src: a.src }] : [],
  );
  const chips = message.attachments.filter(
    (a) => !(a.kind === "image" && a.src),
  );
  return (
    <div className="user-row">
      <div className="user-col">
        {thumbs.length > 0 && <AttachmentThumbs thumbs={thumbs} />}
        {message.text && <div className="user">{message.text}</div>}
        {chips.length > 0 && <Chips attachments={chips} />}
      </div>
    </div>
  );
};

// A user message and the replies that follow it (more than one when a steer split a reply).
interface Turn {
  key: string;
  user?: UserMessage;
  replies: AssistantMessage[];
}

function toTurns(messages: ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user")
      turns.push({ key: message.id, user: message, replies: [] });
    else {
      const last = turns.at(-1);
      if (last) last.replies.push(message);
      else turns.push({ key: message.id, replies: [message] });
    }
  }
  return turns;
}

/** The conversation: scrolls inside the window, follows the newest text while the reader is at the bottom, and keeps its bottom padding in step with the prompt box. */
const Messages = () => {
  const { state } = useChat();
  // Questions whose tool call is not on screen (it should not happen, but a question nobody can see would stop the run until Stop is pressed) get a place above the messages.
  const shownCalls = new Set(
    state.messages.flatMap((m) =>
      m.role === "assistant" ? (m.tools ?? []).map((t) => t.id) : [],
    ),
  );
  const orphanApprovals = state.approvals.filter(
    (a) => !a.callId || !shownCalls.has(a.callId),
  );
  const scroller = useRef<HTMLDivElement>(null);
  // True while the reader is at (or near) the bottom: new text then keeps scrolling into view. Scrolling up lets go; sending a message or the jump button takes it back.
  const follow = useRef(true);
  const [away, setAway] = useState(false);

  const { messages, pending, busy, ready, conversationId, configured } = state;

  // The page's bottom clearance = the prompt box (it grows with its text and its files) + its offset + the fade above it.
  useEffect(() => {
    const page = scroller.current?.parentElement;
    const box = page?.querySelector<HTMLElement>(".input-box-container");
    if (!page || !box) return;
    const sync = () =>
      page.style.setProperty(
        "--input-clearance",
        `${box.offsetHeight + BOX_OFFSET + FADE}px`,
      );
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const jump = (behavior: ScrollBehavior) => {
    const el = scroller.current;
    if (!el) return;
    follow.current = true;
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  };

  // Opening a conversation (first load, a new chat) starts fresh at its end with the jump button hidden.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids are the trigger, not inputs
  useLayoutEffect(() => {
    follow.current = true;
    setAway(false);
    if (ready) jump("instant");
  }, [ready, conversationId]);

  // A message the reader just sent always scrolls into view, even if they had scrolled up.
  const lastUser = messages.findLast((m) => m.role === "user")?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new last user message is the trigger
  useEffect(() => {
    if (lastUser) jump("smooth");
  }, [lastUser]);

  // After every render that changed what is on screen: keep the end in view while following. A blank chat has no end to follow (its first screen is read from the top).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (messages.length === 0 && pending.length === 0) {
      el.scrollTop = 0;
      setAway(false);
    } else if (follow.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    if (messages.length === 0 && pending.length === 0) {
      follow.current = true;
      setAway(false);
      return;
    }
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    follow.current = gap < 96;
    setAway(gap > 240);
  };

  const turns = toTurns(messages);
  const last = messages.at(-1);
  // Sent, but nothing has come back yet (the first event of the reply has not arrived).
  const waiting =
    busy &&
    (last === undefined || last.role === "user") &&
    pending.length === 0;

  // Nothing to show yet: the blank chat (its scroll area is laid out differently, see `.messages-scroll.blank`).
  const blank = ready && turns.length === 0 && pending.length === 0;
  const loading = !ready && turns.length === 0;
  const lastReplyId = messages.findLast((m) => m.role === "assistant")?.id;

  return (
    <>
      <div
        className={`messages-scroll${blank ? " blank" : ""}`}
        ref={scroller}
        onScroll={onScroll}
      >
        <div className="column">
          {!configured && (
            <div className="banner" role="alert">
              <KeyRound size={16} strokeWidth={1.75} />
              <div>
                SubQ's API key is missing. Add <code>SUBQ_API_KEY</code> to{" "}
                <code>.env</code>, then restart the server.
              </div>
            </div>
          )}

          {loading && (
            <div
              className="chat-loading"
              role="status"
              aria-busy="true"
              aria-label="Loading conversation"
            >
              <div className="chat-loading-user" />
              <div className="chat-loading-lines">
                <i />
                <i />
                <i />
              </div>
            </div>
          )}

          {blank && <EmptyState />}

          {orphanApprovals.length > 0 && (
            <div className="approval-dock">
              {orphanApprovals.map((a) => (
                <ApprovalCard key={a.id} approval={a} />
              ))}
            </div>
          )}

          {turns.map((turn) => (
            <section className="turn" key={turn.key}>
              {turn.user && <UserRow message={turn.user} />}
              {groupReplies(turn.replies).map(({ reply, more, joined }) => (
                <Reply
                  key={reply.id}
                  reply={reply}
                  more={more}
                  joined={joined}
                  canRetry={reply.id === lastReplyId && !busy}
                />
              ))}
            </section>
          ))}

          {waiting && (
            <div className="typing" role="img" aria-label="SubQ is thinking">
              <i />
              <i />
              <i />
            </div>
          )}

          {pending.length > 0 && (
            <div className="pending-list">
              {pending.map((item) => (
                <div className="pending" key={item.id}>
                  <UserRow message={item} />
                  <div className="pending-label">
                    {item.kind === "steer"
                      ? "Steering: joins the reply at its next step"
                      : "Queued: runs after the current reply"}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {away && (turns.length > 0 || pending.length > 0) && (
        <button
          type="button"
          className="jump-latest"
          onClick={() => jump("smooth")}
          aria-label="Jump to the latest message"
        >
          <ArrowDown size={18} strokeWidth={1.75} />
        </button>
      )}

      {/* Screen readers hear "responding" and "done", not every word as it streams */}
      <div className="sr-only" role="status" aria-live="polite">
        {busy
          ? "SubQ is responding"
          : ready && messages.length > 0
            ? "Response complete"
            : ""}
      </div>
    </>
  );
};

export default Messages;
