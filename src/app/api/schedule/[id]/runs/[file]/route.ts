import { connection } from "next/server";
import { ScheduleInputError } from "@/lib/schedule-input";
import { fail } from "@/server/guard";
import { schedule } from "@/server/schedule";
import { actionId, answer } from "@/server/schedule-http";
import { isRunFile } from "@/server/scheduled-runs";

/** One run in full: the result text, the header facts and what the run was built from. `file` is a name from the run history. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; file: string }> },
) {
  await connection();
  return answer(async () => {
    const { id, file } = await context.params;
    actionId(id);
    if (!isRunFile(file)) throw new ScheduleInputError("Invalid run file.");
    try {
      return Response.json(
        { run: schedule().show(id, file) },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      // The file is gone, or this is not a run: the page shows the reason as it is.
      if (err instanceof Error && !/^No scheduled action/.test(err.message))
        return fail(404, err.message);
      throw err;
    }
  });
}
