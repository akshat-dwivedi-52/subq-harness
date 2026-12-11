import { refuseCrossSite } from "@/server/guard";
import { schedule } from "@/server/schedule";
import { actionId, answer } from "@/server/schedule-http";

/** Starts an action now, outside its schedule (also settles a missed run). It answers at once; the run goes on in the background. */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  return answer(async () => {
    const id = actionId((await context.params).id);
    return Response.json({ action: schedule().run(id) });
  });
}
