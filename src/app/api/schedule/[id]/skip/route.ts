import { refuseCrossSite } from "@/server/guard";
import { schedule } from "@/server/schedule";
import { actionId, answer } from "@/server/schedule-http";

/** Ignores a missed run and waits for the next time (a one-shot becomes done). */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  return answer(async () => {
    const id = actionId((await context.params).id);
    return Response.json({ action: schedule().skip(id) });
  });
}
