import { fail, refuseCrossSite } from "@/server/guard";
import { getConversation, isConversationId } from "@/server/registry";

/** Stops the reply being written (what was written so far stays). Body: `{ conversationId }`. */
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  const id = (body as { conversationId?: unknown } | null)?.conversationId;
  if (!isConversationId(id))
    return fail(400, "Missing or invalid conversationId.");
  getConversation(id).stop();
  return Response.json({ ok: true });
}
