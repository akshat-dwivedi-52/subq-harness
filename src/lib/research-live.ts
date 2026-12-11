// What a running agent of a research is saying, as the page shows it. The SDK reports it as `subagent_delta` events that carry the text of the agent's CURRENT model turn so far
// (`partialText`, `partialThinking`; they start over with each turn). The page shows the end of it: a long reply is read when it is finished, and sending all of it at every
// update would be many kilobytes several times a second.
import type { ResearchLive } from "./protocol";
import { classifyReasoningStart, withoutOpaqueReasoning } from "./reasoning";

/** How much of the end of each is shown. */
export const LIVE_TAIL = { text: 1500, thinking: 600 } as const;

const tail = (text: string, max: number): string =>
  text.length <= max ? text : `…${text.slice(text.length - max)}`;

/** The part of a `subagent_delta` event the page shows; undefined when there is nothing to show yet. Reasoning SubQ encrypted (or has not yet shown to be readable) is left out. */
export function liveFromDelta(delta: {
  partialText?: string;
  partialThinking?: string;
}): ResearchLive | undefined {
  const text = (delta.partialText ?? "").trim();
  const reasoning = delta.partialThinking ?? "";
  const thinking =
    reasoning !== "" && classifyReasoningStart(reasoning) === "text"
      ? withoutOpaqueReasoning(reasoning).text
      : "";
  if (!text && !thinking) return undefined;
  return {
    ...(text ? { text: tail(text, LIVE_TAIL.text) } : {}),
    ...(thinking ? { thinking: tail(thinking, LIVE_TAIL.thinking) } : {}),
  };
}
