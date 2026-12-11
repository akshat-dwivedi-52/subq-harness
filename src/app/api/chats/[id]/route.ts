import { cleanTitle, isConversationId } from "@/lib/chats";
import { chats } from "@/server/chats";
import { deleteChat } from "@/server/delete";
import { fail, refuseCrossSite } from "@/server/guard";
import { takeConversation } from "@/server/registry";

interface Context {
  params: Promise<{ id: string }>;
}

/** Renames and/or pins a chat. Body: `{ title?: string, pinned?: boolean }`; anything else is refused by name. */
export async function PATCH(request: Request, context: Context) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const { id } = await context.params;
  if (!isConversationId(id)) return fail(400, "Invalid chat id.");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return fail(400, "Expected a JSON object.");
  const { title, pinned, ...unknown } = body as Record<string, unknown>;
  const extra = Object.keys(unknown);
  if (extra.length > 0) return fail(400, `Unknown field: ${extra.join(", ")}.`);
  if (title === undefined && pinned === undefined)
    return fail(400, "Send a title and/or pinned.");
  if (pinned !== undefined && typeof pinned !== "boolean")
    return fail(400, "pinned must be true or false.");
  if (title !== undefined && cleanTitle(title) === undefined)
    return fail(400, "A chat name is 1 to 120 characters.");

  if (typeof title === "string" && !chats.rename(id, title))
    return fail(404, "No such chat.");
  if (typeof pinned === "boolean" && !chats.setPinned(id, pinned))
    return fail(404, "No such chat.");
  return Response.json({ ok: true });
}

/** Deletes a chat for good: stops it if a reply is being written, closes it, removes its saved conversation. */
export async function DELETE(request: Request, context: Context) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const { id } = await context.params;
  if (!isConversationId(id)) return fail(400, "Invalid chat id.");

  try {
    deleteChat(id, { take: takeConversation, store: chats });
  } catch (err) {
    console.error("[subq] could not delete chat files:", err);
    return fail(500, "Could not delete the chat's files.");
  }
  return Response.json({ ok: true });
}
