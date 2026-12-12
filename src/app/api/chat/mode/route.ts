import { isApprovalMode } from "@/lib/approvals";
import { fail, refuseCrossSite } from "@/server/guard";
import { isConversationId, peekConversation } from "@/server/registry";

/** Chooses whether edits go ahead without asking. Body: `{ conversationId, mode: "manual" | "accept-edits" }`. Deleting always asks. */
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  const { conversationId, mode } = (body ?? {}) as Record<string, unknown>;
  if (!isConversationId(conversationId))
    return fail(400, "Missing or invalid conversationId.");
  if (!isApprovalMode(mode))
    return fail(400, "mode must be manual or accept-edits.");
  const conversation = peekConversation(conversationId);
  if (!conversation) return fail(404, "That chat is not open.");
  conversation.setApprovalMode(mode);
  return Response.json({ ok: true });
}
