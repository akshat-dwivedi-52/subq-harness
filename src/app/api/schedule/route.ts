import { connection } from "next/server";
import { parseCreate } from "@/lib/schedule-input";
import { refuseCrossSite } from "@/server/guard";
import { schedule } from "@/server/schedule";
import { answer, jsonBody } from "@/server/schedule-http";

/** Every scheduled action, soonest delivery first, and the tools an action may be given. */
export async function GET() {
  // What is on disk right now: never prerender or cache it.
  await connection();
  return answer(() => {
    const host = schedule();
    return Response.json(
      { actions: host.list(), tools: host.tools() },
      { headers: { "Cache-Control": "no-store" } },
    );
  });
}

/** Schedules a new action. Body: the SDK's input (`instructions`, `task`, `tools?`, `timeoutMs?`, `role?`, `scheduled_action`). */
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  return answer(async () => {
    const input = parseCreate(await jsonBody(request));
    return Response.json({ action: schedule().create(input) }, { status: 201 });
  });
}
