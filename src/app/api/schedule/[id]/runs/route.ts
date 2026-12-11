import { connection } from "next/server";
import { schedule } from "@/server/schedule";
import { actionId, answer } from "@/server/schedule-http";

/** The run history of an action, newest first. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  return answer(async () => {
    const id = actionId((await context.params).id);
    return Response.json(
      { runs: schedule().runs(id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  });
}
