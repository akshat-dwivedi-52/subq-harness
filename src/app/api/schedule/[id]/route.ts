import { parsePatch } from "@/lib/schedule-input";
import { fail, refuseCrossSite } from "@/server/guard";
import { schedule } from "@/server/schedule";
import { actionId, answer, jsonBody } from "@/server/schedule-http";

interface Context {
  params: Promise<{ id: string }>;
}

/** Changes an action. Body: only the fields that change (`instructions`, `task`, `tools`, `timeoutMs`, `role`, and a `scheduled_action` part for the schedule and name). */
export async function PATCH(request: Request, context: Context) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  return answer(async () => {
    const id = actionId((await context.params).id);
    const patch = parsePatch(await jsonBody(request));
    return Response.json({ action: schedule().update(id, patch) });
  });
}

/**
 * Deletes an action. `?force=1` aborts a run that is going; `?purge=1` also deletes its past results. While a run is going and `force` is not given nothing changes and the
 * answer is 409 with the reason, so the page can ask before it aborts anything.
 */
export async function DELETE(request: Request, context: Context) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  return answer(async () => {
    const id = actionId((await context.params).id);
    const params = new URL(request.url).searchParams;
    const result = await schedule().delete(id, {
      force: params.get("force") === "1",
      purge: params.get("purge") === "1",
    });
    if (result.ok) return Response.json({ ok: true });
    if (result.reason === "not_found")
      return fail(404, `No scheduled action with id "${id}".`);
    return fail(409, result.message);
  });
}
