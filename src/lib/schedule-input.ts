// What the schedule routes accept, checked before it reaches the SDK. The body is untrusted JSON (a script on this machine that passes the Origin check could send one),
// so it is parsed against an exact shape: only known fields, the right types, sane sizes. What a value MEANS (a time in the past, a lead time longer than the repeat gap, a tool the
// pool does not have) is the SDK's question: it answers with one error that lists every problem, and the page shows it as it is.
import { z } from "zod";
import {
  NAME_MAX,
  RETRIES_MAX,
  type ScheduledInput,
  type ScheduledPatch,
} from "./schedule";

/** A body that does not have the shape the page sends. The route answers 400 with the message. */
export class ScheduleInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleInputError";
  }
}

// Long enough for any real instructions, short enough that a wrong body cannot fill the disk or the page.
const TEXT_MAX = 20_000;
const TOOLS_MAX = 50;

const span = z
  .string()
  .regex(/^\d{2,}:\d{2}:\d{2}$/, "must look like DD:HH:MM");
const name = z.string().trim().min(1, "is required").max(NAME_MAX);
const text = z.string().trim().min(1, "is required").max(TEXT_MAX);

const scheduleFields = {
  name,
  timeToDeliver: span,
  meridiem: z.enum(["AM", "PM"]),
  startCookingInAdvance: span,
  repeatEvery: span,
  retries: z.number().int().min(0).max(RETRIES_MAX),
  onMissed: z.enum(["skip", "run"]),
};

const role = z.string().trim().max(200);
const tools = z.array(z.string().min(1).max(100)).max(TOOLS_MAX);
const timeoutMs = z.number().positive().finite();

const createSchema = z
  .object({
    role: role.optional(),
    instructions: text,
    task: text,
    tools: tools.optional(),
    timeoutMs: timeoutMs.optional(),
    scheduled_action: z
      .object({
        id: z.string().min(1).max(48),
        name: scheduleFields.name,
        timeToDeliver: scheduleFields.timeToDeliver,
        meridiem: scheduleFields.meridiem,
        startCookingInAdvance: scheduleFields.startCookingInAdvance.optional(),
        repeatEvery: scheduleFields.repeatEvery.optional(),
        retries: scheduleFields.retries.optional(),
        onMissed: scheduleFields.onMissed.optional(),
      })
      .strict(),
  })
  .strict();

const patchSchema = z
  .object({
    role: role.optional(),
    instructions: text.optional(),
    task: text.optional(),
    tools: tools.optional(),
    timeoutMs: timeoutMs.optional(),
    scheduled_action: z
      .object({
        name: scheduleFields.name.optional(),
        timeToDeliver: scheduleFields.timeToDeliver.optional(),
        meridiem: scheduleFields.meridiem.optional(),
        startCookingInAdvance: scheduleFields.startCookingInAdvance.optional(),
        repeatEvery: scheduleFields.repeatEvery.optional(),
        retries: scheduleFields.retries.optional(),
        onMissed: scheduleFields.onMissed.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

// One line naming the first thing wrong, in the user's words ("scheduled_action.name: is required").
function firstProblem(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "The request is not valid.";
  const where = issue.path.join(".");
  if (issue.code === "unrecognized_keys")
    return `Unknown field: ${issue.keys.join(", ")}.`;
  // A missing field reads better as "is required" than as the validator's "expected string, received undefined".
  const message = /received undefined/.test(issue.message)
    ? "is required"
    : issue.message;
  return where ? `${where}: ${message}` : message;
}

/** A new action's body, checked. In: parsed JSON, out: the SDK's input, or a `ScheduleInputError`. */
export function parseCreate(body: unknown): ScheduledInput {
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) throw new ScheduleInputError(firstProblem(parsed.error));
  return parsed.data as ScheduledInput;
}

/** An edit's body (only the fields that change), checked. At least one field must be there. */
export function parsePatch(body: unknown): ScheduledPatch {
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) throw new ScheduleInputError(firstProblem(parsed.error));
  const patch = parsed.data as ScheduledPatch;
  const changes = Object.entries(patch).some(([key, value]) =>
    key === "scheduled_action"
      ? value !== undefined && Object.keys(value).length > 0
      : value !== undefined,
  );
  if (!changes) throw new ScheduleInputError("Nothing to change.");
  return patch;
}
