// What a reply that has ended (stopped, or failed) shows for the tools and research steps that were still going when it ended: nothing will ever finish them, so they are "stopped".
import { type AssistantMessage, NO_RESULT_NOTE } from "./protocol";

// The items with every running one stopped; the same array when none was running.
function stopRunning<T extends { status: string }>(
  items: T[] | undefined,
): T[] | undefined {
  if (!items?.some((item) => item.status === "running")) return items;
  return items.map((item) =>
    item.status === "running" ? { ...item, status: "stopped" } : item,
  );
}

/** The `tools` and `research` of the reply with nothing running any more. A stopped call that has no result gets the same note a reloaded chat shows. */
export function settleStopped(
  reply: AssistantMessage,
): Pick<AssistantMessage, "tools" | "research"> {
  const stopped = stopRunning(reply.tools);
  const tools =
    stopped === reply.tools
      ? stopped
      : stopped?.map((call) =>
          call.status === "stopped" && call.result === undefined
            ? { ...call, result: NO_RESULT_NOTE }
            : call,
        );
  return { tools, research: stopRunning(reply.research) };
}
