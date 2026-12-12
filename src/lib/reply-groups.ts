// A reply that uses tools is several model turns in a row (see AssistantMessage), each its own message. Drawn one under another, every tool-only turn would get a box of its own. Like the
// reference harness, tool calls with nothing visible between them share ONE block: this decides which turns do.
import type {
  AssistantMessage,
  ResearchActivity,
  ResearchLive,
  ToolCallInfo,
} from "./protocol";
import { RESEARCH_TOOL } from "./research";
import { SUBAGENTS_TOOL } from "./subagents";

/** One reply as it is drawn. A head owns a block of tools and the tools of the `more` replies after it; a `joined` reply has had its tools drawn by its head and shows only what is left (a note). */
export interface ReplyGroup {
  reply: AssistantMessage;
  /** The replies after this one whose tools are drawn in this one's block. */
  more: AssistantMessage[];
  /** This reply's tools are drawn by an earlier reply. */
  joined: boolean;
}

/** One row of a tool block: the call, and what its agents did under it and are saying now (only a research call and a sub agent's call have those). */
export interface ToolItem {
  call: ToolCallInfo;
  research?: readonly ResearchActivity[];
  live?: Readonly<Record<string, ResearchLive>>;
}

// A turn that said nothing, only called tools: no text, no visible or hidden reasoning.
const toolsOnly = (r: AssistantMessage): boolean =>
  (r.tools?.length ?? 0) > 0 &&
  r.text === "" &&
  r.thinking === "" &&
  r.thinkingHidden !== true;

// A turn whose last visible thing is its tool block: it ended normally, so no note (stopped, error, cut off) sits after the tools.
const endsWithTools = (r: AssistantMessage): boolean =>
  (r.tools?.length ?? 0) > 0 &&
  r.status === "done" &&
  r.finishReason === undefined;

/** The replies of one turn, each marked as the head of a tool block or as joined to the block before it. */
export function groupReplies(
  replies: readonly AssistantMessage[],
): ReplyGroup[] {
  const out: ReplyGroup[] = [];
  let head: ReplyGroup | undefined;
  let tail: AssistantMessage | undefined;
  for (const reply of replies) {
    if (head && tail && endsWithTools(tail) && toolsOnly(reply)) {
      head.more.push(reply);
      out.push({ reply, more: [], joined: true });
    } else {
      head = { reply, more: [], joined: false };
      out.push(head);
    }
    tail = reply;
  }
  return out;
}

/** The rows of a block: the head's tools, then those of the replies joined to it, in order. */
export function toolItems(
  reply: AssistantMessage,
  more: readonly AssistantMessage[] = [],
): ToolItem[] {
  return [reply, ...more].flatMap((r) =>
    (r.tools ?? []).map((call) => ({
      call,
      // A research gets the rows that belong to it; a sub agent's call gets the steps tied to ITS id (a reply can hold both, or several sub agents side by side).
      ...(call.name === RESEARCH_TOOL && r.research
        ? { research: r.research.filter((a) => !a.call) }
        : {}),
      ...(call.name === SUBAGENTS_TOOL && r.research
        ? { research: r.research.filter((a) => a.call === call.id) }
        : {}),
      ...((call.name === RESEARCH_TOOL || call.name === SUBAGENTS_TOOL) &&
      r.researchLive
        ? { live: r.researchLive }
        : {}),
    })),
  );
}
