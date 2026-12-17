import { connection } from "next/server";
import { fail, refuseCrossSite } from "@/server/guard";
import { PromptRejected, promptStore } from "@/server/prompt-store";
import { SystemPromptError } from "@/server/system-prompt";

// The prompt is a few thousand characters at most; a body far past that is not a prompt.
const MAX_BODY_BYTES = 100_000;

// What a failure is told as: the person's mistakes are 400s, and a default prompt that cannot be read is the server's problem (the message says how to fix it).
function failure(err: unknown): Response {
  if (err instanceof PromptRejected) return fail(400, err.message);
  if (err instanceof SystemPromptError) return fail(500, err.message);
  throw err;
}

const noStore = { headers: { "Cache-Control": "no-store" } };

/** The system prompt in use, and whether it is the person's own (saved apart) or the default file's. */
export async function GET(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  await connection();
  try {
    return Response.json(promptStore.get(), noStore);
  } catch (err) {
    return failure(err);
  }
}

/** Saves the person's own prompt. Body: `{ text: string }`. SYSTEM-PROMPT.md is not touched: the text goes to a file of its own in the data folder. */
export async function PUT(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES)
    return fail(413, "That is too large to be a system prompt.");
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  const { text, ...unknown } = (body ?? {}) as Record<string, unknown>;
  if (Object.keys(unknown).length > 0)
    return fail(400, `Unknown field: ${Object.keys(unknown).join(", ")}.`);
  try {
    return Response.json(promptStore.save(text), noStore);
  } catch (err) {
    return failure(err);
  }
}

/** Goes back to the default system prompt: the person's own is deleted, SYSTEM-PROMPT.md is the prompt again. Answers with the prompt now in use. */
export async function DELETE(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  try {
    return Response.json(promptStore.reset(), noStore);
  } catch (err) {
    return failure(err);
  }
}
