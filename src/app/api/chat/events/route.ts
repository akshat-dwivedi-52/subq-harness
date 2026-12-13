import { fail } from "@/server/guard";
import { getConversation, isConversationId } from "@/server/registry";
import { sseResponse } from "@/server/sse";

/**
 * The live channel of one conversation, as Server-Sent Events (`?conversationId=`): a snapshot first, then every event of every run, until the browser leaves.
 * Reading `request.url` makes this handler dynamic, so Next never prerenders or caches it.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("conversationId");
  if (!isConversationId(id))
    return fail(400, "Missing or invalid conversationId.");

  const conversation = getConversation(id, url.searchParams.get("projectId"));
  return sseResponse(request.signal, (send) => conversation.subscribe(send));
}
