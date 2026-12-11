// What the schedule routes share: turning a failure into the JSON answer the page shows.
import { ScheduleInputError } from "@/lib/schedule-input";
import { fail } from "./guard";

/**
 * Runs `work` and turns what it throws into a response: a bad body or an SDK validation problem is the caller's mistake (400, the message is the answer, it already lists every
 * problem), a missing action is 404, anything else is ours (500, logged; the details stay in the log, not in the browser). In: the route's work, out: its response.
 */
export async function answer(work: () => Promise<Response> | Response) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ScheduleInputError) return fail(400, err.message);
    const message = err instanceof Error ? err.message : String(err);
    if (/^No scheduled action/.test(message)) return fail(404, message);
    // The SDK's own mistakes of the caller (ValidationError, ConfigError) read well as they are.
    if (
      err instanceof Error &&
      ["ValidationError", "ConfigError"].includes(err.name)
    )
      return fail(400, message.replace(/^\[Agent Accelerator\]\s*/, ""));
    console.error("[subq] schedule request failed:", err);
    return fail(500, "The scheduler could not do that. See the server log.");
  }
}

/** A JSON body as an object, or a `ScheduleInputError`. */
export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ScheduleInputError("Expected JSON.");
  }
}

/** An action id from the address: a bad one is an input error, never a path. */
export function actionId(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))
    throw new ScheduleInputError("Invalid action id.");
  return id;
}
