import { BUSY_MODES, LIMITS, type SendMode } from "@/lib/protocol";
import { attachmentStore } from "@/server/attachment-store";
import { AttachmentError, buildPrompt } from "@/server/attachments";
import { fail, refuseCrossSite } from "@/server/guard";
import { RETRY_NOTE } from "@/server/history";
import { getConversation, isConversationId } from "@/server/registry";
import { apiKey } from "@/server/subq";

// 10 files of up to 10 MB, plus the text.
const MAX_BODY_BYTES = 128 * 1024 * 1024;

/**
 * Sends a message. The form has `conversationId`, `text`, optionally `mode` (what to do when a reply is still being written: steer, queue or interrupt) and `files`.
 * The answer is immediate (`{ ok, mode }`); the reply itself arrives on the conversation's event stream.
 */
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  if (!apiKey())
    return fail(
      503,
      "SUBQ_API_KEY is not set. Add it to .env and restart the server.",
    );
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES)
    return fail(413, "That upload is too large.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "Expected a form upload.");
  }

  const conversationId = form.get("conversationId");
  if (!isConversationId(conversationId))
    return fail(400, "Missing or invalid conversationId.");
  if (form.get("retry") === "1") {
    const conversation = getConversation(conversationId);
    if (conversation.busy) return fail(409, "A reply is still being written.");
    conversation.send({
      text: "",
      prompt: RETRY_NOTE,
      attachments: [],
      retry: true,
    });
    return Response.json({ ok: true, mode: "ask" });
  }
  const rawText = form.get("text");
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (text.length > LIMITS.maxTextChars)
    return fail(
      413,
      `Messages are limited to ${LIMITS.maxTextChars.toLocaleString("en-US")} characters; attach a text file instead.`,
    );
  const files = form
    .getAll("files")
    .filter((value): value is File => value instanceof File);
  if (!text && files.length === 0)
    return fail(400, "Write a message or attach a file.");
  const rawMode = form.get("mode");
  const mode: SendMode | undefined =
    typeof rawMode === "string" && BUSY_MODES.some((m) => m === rawMode)
      ? (rawMode as SendMode)
      : undefined;

  try {
    const { prompt, attachments } = await buildPrompt(
      text,
      files,
      attachmentStore.add,
    );
    const used = getConversation(
      conversationId,
      typeof form.get("projectId") === "string"
        ? String(form.get("projectId"))
        : undefined,
    ).send({
      text: text || (files.length > 0 ? "See the attached file(s)." : ""),
      prompt,
      attachments,
      mode,
      research: form.get("research") === "1",
    });
    return Response.json({ ok: true, mode: used });
  } catch (err) {
    if (err instanceof AttachmentError) return fail(err.status, err.message);
    console.error("[subq] send failed:", err);
    return fail(
      500,
      err instanceof Error ? err.message : "Could not send the message.",
    );
  }
}
