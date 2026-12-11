// The model's `scheduled_actions` calls, tidied before they reach the SDK. The slips here are ones it was seen to make in the real app, each with one unambiguous meaning, so
// fixing them is better than bouncing the call back and making it try again: a rejected `create` costs a model call, a wait, and a red row in the chat. Anything with more than
// one reading (a time in the past, a tool that does not exist) is NOT touched: the SDK's own message says what is wrong and the model corrects it.
import { slugify } from "./schedule-form";

/** The tidied call, and what was changed (for the log and for tests). */
export interface Tidied {
  args: Record<string, unknown>;
  fixes: string[];
}

/** The lead time when the model gives none: the SDK's own documented default of 10 minutes, or half the gap when the action repeats more often than that. */
export function defaultLead(repeatEvery: unknown): string {
  const m =
    typeof repeatEvery === "string"
      ? /^(\d+):(\d+):(\d+)$/.exec(repeatEvery)
      : null;
  if (m) {
    const gap = Number(m[1]) * 1440 + Number(m[2]) * 60 + Number(m[3]);
    if (gap > 0 && gap <= 10)
      return `00:00:${String(Math.max(1, Math.floor(gap / 2))).padStart(2, "0")}`;
  }
  return "00:00:10";
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * `args` as the model wrote them, with these fixed: no `startCookingInAdvance` on a create (the tool's own field list calls it optional but the SDK then rejects the call), a
 * `timeToDeliver` on a 24-hour clock (21:00 sent as "00:21:00" on the 12-hour clock the SDK wants), an `id` that is not lowercase kebab-case or is missing, and an action id given
 * without its 6 random characters. `knownIds` are the ids that exist now.
 */
export function tidyScheduleCall(
  args: Record<string, unknown>,
  knownIds: readonly string[],
): Tidied {
  const out: Record<string, unknown> = { ...args };
  const fixes: string[] = [];
  const command = typeof args.command === "string" ? args.command : "";
  const sa: Record<string, unknown> | undefined = isObject(
    args.scheduled_action,
  )
    ? { ...args.scheduled_action }
    : undefined;

  if (sa && command === "create") {
    if (typeof sa.name === "string" && sa.name.trim() !== "") {
      const id = typeof sa.id === "string" ? sa.id : "";
      if (id.trim() === "") {
        sa.id = slugify(sa.name);
        fixes.push(`id made from the name: ${sa.id}`);
      } else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 48) {
        sa.id = slugify(id);
        fixes.push(`id made lowercase kebab-case: ${sa.id}`);
      }
    }
    if (
      sa.startCookingInAdvance === undefined ||
      sa.startCookingInAdvance === ""
    ) {
      sa.startCookingInAdvance = defaultLead(sa.repeatEvery);
      fixes.push(
        `startCookingInAdvance defaulted to ${sa.startCookingInAdvance}`,
      );
    }
  }

  if (
    sa &&
    (command === "create" || command === "update") &&
    typeof sa.timeToDeliver === "string"
  ) {
    const m = /^(\d{2,}):(\d{2}):(\d{2})$/.exec(sa.timeToDeliver);
    const hour = m ? Number(m[2]) : undefined;
    if (m && hour !== undefined && hour >= 13 && hour <= 23) {
      sa.timeToDeliver = `${m[1]}:${String(hour - 12).padStart(2, "0")}:${m[3]}`;
      sa.meridiem = "PM";
      fixes.push(
        `a 24-hour time (${m[2]}:${m[3]}) turned into ${hour - 12}:${m[3]} PM`,
      );
    }
  }

  if (
    command === "get" ||
    command === "update" ||
    command === "delete" ||
    command === "run_now" ||
    command === "skip"
  ) {
    const given =
      typeof args.id === "string"
        ? args.id
        : typeof sa?.id === "string"
          ? sa.id
          : undefined;
    if (given && !knownIds.includes(given)) {
      // The id the model remembers may be the slug it chose; the real one ends in 6 random characters. One match only, or it is left alone.
      const matches = knownIds.filter(
        (id) =>
          id.startsWith(`${given}-`) &&
          /^[a-z0-9]{6}$/.test(id.slice(given.length + 1)),
      );
      if (matches.length === 1 && matches[0]) {
        if (typeof args.id === "string") out.id = matches[0];
        else if (sa) sa.id = matches[0];
        fixes.push(`id ${given} completed to ${matches[0]}`);
      }
    }
  }

  if (sa) out.scheduled_action = sa;
  return { args: out, fixes };
}
