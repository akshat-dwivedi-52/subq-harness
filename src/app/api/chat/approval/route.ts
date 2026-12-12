import { isDecision } from "@/lib/approvals";
import { fail, refuseCrossSite } from "@/server/guard";
import { isConversationId, peekConversation } from "@/server/registry";

/** Answers a question a tool asked before changing something. Body: `{ conversationId, id, decision: "yes" | "no" | "always" }`. */
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  const { conversationId, id, decision } = (body ?? {}) as Record<
    string,
    unknown
  >;
  if (!isConversationId(conversationId))
    return fail(400, "Missing or invalid conversationId.");
  if (typeof id !== "string" || !isDecision(decision))
    return fail(
      400,
      "Send the question's id and a decision: yes, no or always.",
    );
  const answered = peekConversation(conversationId)?.answerApproval(
    id,
    decision,
  );
  // Not an error for the page: the question was already answered (another tab) or the run ended.
  return Response.json({ ok: answered === true });
}
