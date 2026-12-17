"use client";

import { CircleAlert, RotateCcw, Square } from "lucide-react";
import { duration } from "@/lib/format";
import type { AssistantMessage } from "@/lib/protocol";
import { toolItems } from "@/lib/reply-groups";
import { useChat } from "./ChatProvider";
import Markdown, { CopyButton } from "./Markdown";
import Thinking, { EncryptedThinking } from "./Thinking";
import ToolCalls from "./ToolCalls";

// What a finish reason other than a normal stop means for the reader.
const FINISH_NOTES: Record<string, string> = {
  length: "The reply was cut off at the model's output limit.",
  max_turns: "Stopped: the limit on model calls for one reply was reached.",
  content_filter: "The reply was blocked by a content filter.",
  refusal: "The model declined to answer.",
};

/**
 * One assistant message: the thinking toggle, the answer as formatted text, and what happened at the end (stopped, failed, cut off). Its tool calls are one block with those of the replies
 * after it that said nothing (`more`); a reply that is `joined` to an earlier block has its tools drawn there and shows only what is left (a note), or nothing.
 */
const Reply = ({
  reply,
  more = [],
  joined = false,
  canRetry = false,
}: {
  reply: AssistantMessage;
  more?: readonly AssistantMessage[];
  joined?: boolean;
  canRetry?: boolean;
}) => {
  const { retry } = useChat();
  const streaming = reply.status === "streaming";
  const hasText = reply.text.length > 0;
  const hasThinking = reply.thinking.length > 0;
  const hasTools = (reply.tools?.length ?? 0) > 0;
  // SubQ returns some replies' reasoning encrypted: there are no words to show, and the reply says so instead of showing the token.
  const hidden = reply.thinkingHidden === true;
  // A turn that ended before saying anything (a steer arrived first) leaves nothing to show.
  if (
    !streaming &&
    !hasText &&
    !hasThinking &&
    !hidden &&
    !hasTools &&
    reply.status === "done"
  )
    return null;

  // Thinking until the answer begins, the model asks for a tool, or the reply ends.
  const thinkingLive =
    streaming && !hasText && !hasTools && reply.thinkingEndedAt === undefined;
  const finished = reply.status === "done" || reply.status === "stopped";
  // A joined reply has no content of its own: it appears only for the note at its end.
  if (
    joined &&
    reply.status !== "stopped" &&
    reply.status !== "error" &&
    !reply.finishReason
  )
    return null;

  return (
    <div className="assistant">
      {hidden && !hasThinking && <EncryptedThinking running={thinkingLive} />}

      {hasThinking && (
        <Thinking
          text={reply.thinking}
          running={thinkingLive}
          startedAt={reply.thinkingStartedAt}
          endedAt={reply.thinkingEndedAt}
          ms={reply.thinkingMs}
          partHidden={hidden}
        />
      )}

      {hasText && <Markdown text={reply.text} streaming={streaming} />}

      {hasTools && !joined && <ToolCalls items={toolItems(reply, more)} />}

      {streaming && !hasText && !hasThinking && !hidden && !hasTools && (
        <div className="typing" role="img" aria-label="SubQ is thinking">
          <i />
          <i />
          <i />
        </div>
      )}

      {reply.status === "stopped" && (
        <div className="notice">
          <Square size={12} fill="currentColor" strokeWidth={0} />
          <span>Stopped</span>
        </div>
      )}

      {reply.status === "error" && (
        <div className="notice error" role="alert">
          <CircleAlert size={16} strokeWidth={1.75} />
          <span>{reply.error ?? "Something went wrong."}</span>
          {canRetry && (
            <button
              type="button"
              className="tool-button"
              onClick={() => retry(reply.id)}
            >
              <RotateCcw size={13} strokeWidth={1.75} />
              Retry
            </button>
          )}
        </div>
      )}

      {reply.finishReason && reply.status === "done" && (
        <div className="notice">
          <CircleAlert size={14} strokeWidth={1.75} />
          <span>
            {FINISH_NOTES[reply.finishReason] ??
              `Finished early (${reply.finishReason}).`}
          </span>
        </div>
      )}

      {finished && hasText && (
        <div className="reply-tools">
          <CopyButton text={reply.text} label="Copy reply" />
          {reply.workMs !== undefined ? (
            // The answer that ends a task of several runs (a research, a sub agent in the background): the whole task, with this reply's own turn on hover. The turn alone ("2.5s" for the run
            // that started a 7-minute research) hid how long the person actually waited.
            <span
              className="reply-meta"
              title={
                reply.durationMs === undefined
                  ? undefined
                  : `This reply took ${duration(reply.durationMs)}; the rest of the time went on work in the background`
              }
            >
              Worked for {duration(reply.workMs)}
            </span>
          ) : (
            reply.durationMs !== undefined && (
              <span className="reply-meta">{duration(reply.durationMs)}</span>
            )
          )}
        </div>
      )}
    </div>
  );
};

export default Reply;
