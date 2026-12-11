// Rebuilds the chat's messages from the SDK's saved conversation (after a reload or a restart).
import type { ContentPart, Message } from "agent-accelerator";
import {
  type AttachmentInfo,
  type ChatMessage,
  NO_RESULT_NOTE,
  type ResearchActivity,
  type ToolCallInfo,
} from "@/lib/protocol";
import { withoutOpaqueReasoning } from "@/lib/reasoning";
import { withoutResearchHint } from "@/lib/research";
import { clipArgs, resultText } from "@/lib/tools";
import { ATTACHED_FILE } from "./attachments";

/** What the SDK's error result says when a tool was aborted (Stop pressed while it ran). */
const TOOL_ABORTED = "Tool execution aborted";

/**
 * What a "Retry" sends. A failed (or stopped) run keeps the user's prompt in the SDK's history and drops only the reply, so retrying must not send the prompt again
 * (a large attachment would be in the model's context twice). This short note asks the model to answer the prompt that is already there; the chat never shows it.
 */
export const RETRY_NOTE =
  "[retry] Your previous attempt to answer my last message failed. Please answer it now.";

// One user message: the typed text, and a chip per attached file instead of the file's whole content.
function userParts(content: Message["content"]): {
  text: string;
  attachments: AttachmentInfo[];
} {
  if (typeof content === "string") return split(content, []);
  const attachments: AttachmentInfo[] = [];
  const texts: string[] = [];
  for (const part of content as ContentPart[]) {
    if (part.type === "text") texts.push(part.text);
    else if (part.type === "image")
      attachments.push({ name: "image", kind: "image" });
  }
  return split(texts.join("\n"), attachments);
}

function split(text: string, found: AttachmentInfo[]) {
  const attachments = [...found];
  const rest = withoutResearchHint(text)
    .replace(ATTACHED_FILE, (_all, name: string) => {
      attachments.push({ name, kind: "text" });
      return "";
    })
    .trim();
  return { text: rest, attachments };
}

/** What `historyToChat` needs to know besides the messages. */
export interface HistoryOptions {
  /** A run is going now: a tool call without a result is still running, not lost. */
  running?: boolean;
  /** What the research calls of this chat did, by call id (see research-log.ts): it goes on the reply that made the call. */
  research?: Readonly<Record<string, readonly ResearchActivity[]>>;
}

/**
 * The saved conversation as chat messages. Each model turn is its own reply (its reasoning, its text, the tool calls it made), and a tool's result is put on the call that asked for it,
 * so a reply that used tools reads in the order it happened. In: the SDK's messages, out: what the chat shows.
 */
export function historyToChat(
  messages: readonly Message[],
  options: HistoryOptions = {},
): ChatMessage[] {
  const out: ChatMessage[] = [];
  // Every call by id, to give it its result when the tool message comes.
  const calls = new Map<string, ToolCallInfo>();
  messages.forEach((message, index) => {
    if (message.role === "user") {
      const { text, attachments } = userParts(message.content);
      if (text === RETRY_NOTE) return;
      out.push({ role: "user", id: `h${index}`, text, attachments });
      return;
    }
    if (message.role === "tool") {
      if (typeof message.content === "string") return;
      for (const part of message.content as ContentPart[]) {
        if (part.type !== "tool_result") continue;
        const call = calls.get(part.id);
        if (!call) continue;
        const text = resultText(part.result);
        // Stop aborts a running tool, and the SDK saves that as an error result: it is a stop, not a failure.
        if (part.isError && text.includes(TOOL_ABORTED)) {
          call.status = "stopped";
          call.result = NO_RESULT_NOTE;
        } else {
          call.status = part.isError ? "error" : "done";
          call.result = text;
        }
      }
      return;
    }
    if (message.role !== "assistant") return;
    let text = "";
    let thinking = "";
    let hidden = false;
    const tools: ToolCallInfo[] = [];
    if (typeof message.content === "string") text = message.content;
    else
      for (const part of message.content as ContentPart[]) {
        if (part.type === "text") text += part.text;
        else if (part.type === "thinking") {
          // SubQ sometimes returns its reasoning encrypted (one opaque `rt1.0.` token): that is not words, so it is not shown as thinking.
          const reasoning = withoutOpaqueReasoning(part.thinking);
          thinking += reasoning.text;
          hidden ||= reasoning.hidden;
        } else if (part.type === "tool_call") {
          const call: ToolCallInfo = {
            id: part.id,
            name: part.name,
            args: clipArgs(part.arguments),
            status: "running",
          };
          tools.push(call);
          calls.set(call.id, call);
        }
      }
    if (!text && !thinking && !hidden && tools.length === 0) return;
    const saved = tools.flatMap((t) => options.research?.[t.id] ?? []);
    out.push({
      role: "assistant",
      id: `h${index}`,
      text,
      thinking,
      ...(tools.length > 0 ? { tools } : {}),
      ...(saved.length > 0 ? { research: saved } : {}),
      ...(hidden ? { thinkingHidden: true } : {}),
      status: "done",
    });
  });
  // A call that never got a result (the run was stopped or the server stopped while the tool ran) is not running any more: say so, unless a run is going now.
  if (!options.running)
    for (const call of calls.values())
      if (call.status === "running") {
        call.status = "stopped";
        call.result = NO_RESULT_NOTE;
      }
  return out;
}
