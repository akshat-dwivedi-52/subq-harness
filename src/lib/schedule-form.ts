// The Scheduled page's form: what the screen edits (a date, a time, whole numbers) turned into what the server takes (the SDK's `DD:HH:MM` strings and its 12-hour clock),
// and back. Pure: no React and no clock of its own (the caller passes `now`, which a server render must not read).
// The rule that matters most is in `buildPatch`: only fields the user CHANGED are sent, because the SDK reads a delivery time as "days from today", so re-sending an
// unchanged time would quietly move the next delivery.
import {
  NAME_MAX,
  RETRIES_MAX,
  type ScheduledAction,
  type ScheduledInput,
  type ScheduledPatch,
} from "./schedule";

/** A length of time as three whole numbers (the SDK's `DD:HH:MM`; hours 0-23, minutes 0-59). */
export interface Span {
  days: number;
  hours: number;
  minutes: number;
}

/** Everything the form edits. */
export interface ActionForm {
  /** Only for a new action (the SDK adds 6 random characters). Empty = made from the name. */
  id: string;
  name: string;
  role: string;
  /** The worker's system prompt. */
  instructions: string;
  /** What the worker does on every run. */
  task: string;
  tools: string[];
  /** The delivery as a local date `YYYY-MM-DD` and time `HH:MM` (24 hours); the SDK's 12-hour clock is only the wire format. */
  deliverDate: string;
  deliverTime: string;
  /** How long before delivery the run starts. */
  lead: Span;
  repeat: boolean;
  every: Span;
  retries: number;
  /** The longest one run may take, in minutes; empty = no limit of its own. */
  limitMinutes: string;
  /** What to do when the app was not running at the delivery time: wait for a choice, skip it, or run when back. */
  onMissed: "ask" | "skip" | "run";
}

/** The SDK's default lead time. */
export const DEFAULT_LEAD: Span = { days: 0, hours: 0, minutes: 10 };
const DAILY: Span = { days: 1, hours: 0, minutes: 0 };

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** A `DD:HH:MM` string as numbers; anything else gives `fallback`. */
export function parseSpan(text: string | undefined, fallback: Span): Span {
  const m = /^(\d+):(\d+):(\d+)$/.exec(text ?? "");
  if (!m) return fallback;
  return { days: Number(m[1]), hours: Number(m[2]), minutes: Number(m[3]) };
}

/** Numbers as the SDK's `DD:HH:MM`. */
export const spanString = (s: Span): string =>
  `${pad2(s.days)}:${pad2(s.hours)}:${pad2(s.minutes)}`;

/** The length in minutes. */
export const spanMinutes = (s: Span): number =>
  s.days * 1440 + s.hours * 60 + s.minutes;

/** A length in words: `1 day`, `12 hours`, `1 day 2 hours 30 minutes`; `none` for zero. */
export function spanLabel(s: Span): string {
  const part = (n: number, unit: string): string[] =>
    n > 0 ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : [];
  const parts = [
    ...part(s.days, "day"),
    ...part(s.hours, "hour"),
    ...part(s.minutes, "minute"),
  ];
  return parts.length > 0 ? parts.join(" ") : "none";
}

/** A repeat gap in words: `every day`, `every 12 hours`, `every 2 days 3 hours`; `runs once` for none. */
export function repeatLabel(every: string | undefined): string {
  if (!every) return "runs once";
  const label = spanLabel(parseSpan(every, { days: 0, hours: 0, minutes: 0 }));
  return /^1 \w+$/.test(label) ? `every ${label.slice(2)}` : `every ${label}`;
}

/** How far away a moment is, short: `in under a minute`, `in 45 min`, `in 15 h 30 min`, `in 2 d 3 h`; `now` when it is not in the future. In: milliseconds from now. */
export function untilLabel(ms: number): string {
  if (ms <= 0) return "now";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "in under a minute";
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  const parts = [
    ...(d > 0 ? [`${d} d`] : []),
    ...(h > 0 ? [`${h} h`] : []),
    ...(m > 0 && d === 0 ? [`${m} min`] : []), // minutes are noise once it is days away
  ];
  return `in ${parts.join(" ")}`;
}

/** A local clock string `YYYY-MM-DDTHH:mm:ss` as a date and a time; undefined when it is not one. */
export function localParts(
  iso: string | null | undefined,
): { date: string; time: string } | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso ?? "");
  return m?.[1] && m[2] ? { date: m[1], time: m[2] } : undefined;
}

// A local date and time from the two form strings, or undefined when either is not valid.
function localDate(date: string, time: string): Date | undefined {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return undefined;
  const [y, mo, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const [h, mi] = [Number(t[1]), Number(t[2])];
  const at = new Date(y, mo - 1, day, h, mi, 0, 0);
  // `new Date` rolls 2026-02-31 over to March: a date that does not exist is not a date
  return at.getFullYear() === y &&
    at.getMonth() === mo - 1 &&
    at.getDate() === day &&
    at.getHours() === h &&
    at.getMinutes() === mi
    ? at
    : undefined;
}

/** A local clock string as `Dec 5, 7:00 AM` (the machine's time zone, as the SDK's); `–` for none. */
export function whenLabel(iso: string | null | undefined): string {
  const parts = localParts(iso);
  if (!parts) return iso ? iso : "–";
  const at = localDate(parts.date, parts.time);
  return at
    ? at.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : (iso ?? "–");
}

/** The moment a local clock string (`YYYY-MM-DDTHH:mm:ss`) names, as a Date; undefined when it is not one. */
export function momentOf(iso: string | null | undefined): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(iso ?? "");
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return new Date(y, mo - 1, d, h, mi, s);
}

/** The delivery the two form strings mean, as a local Date; undefined when they are not a valid date and time. */
export const deliveryAt = (date: string, time: string): Date | undefined =>
  localDate(date, time);

// A local date as `YYYY-MM-DD`.
const ymd = (d: Date): string =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// Whole calendar days from one `YYYY-MM-DD` to another (UTC arithmetic on the dates, so a daylight saving change cannot make a day 23 or 25 hours).
function dayDiff(from: string, to: string): number {
  const a = from.split("-").map(Number);
  const b = to.split("-").map(Number);
  const ms = (p: number[]): number =>
    Date.UTC(p[0] ?? 0, (p[1] ?? 1) - 1, p[2] ?? 1);
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}

/** The SDK's delivery time for a date and time: `DD` calendar days from today, `HH:MM` on a 12-hour clock with AM or PM. Undefined when the date is not valid or is before today. */
export function deliverySpec(
  date: string,
  time: string,
  now: Date,
): { timeToDeliver: string; meridiem: "AM" | "PM" } | undefined {
  const at = localDate(date, time);
  if (!at) return undefined;
  const days = dayDiff(ymd(now), date);
  if (days < 0) return undefined;
  const h24 = at.getHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return {
    timeToDeliver: `${pad2(days)}:${pad2(h12)}:${pad2(at.getMinutes())}`,
    meridiem: h24 >= 12 ? "PM" : "AM",
  };
}

/** A lowercase kebab-case id (at most 48 characters) from a name; `action` when nothing usable is left. */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "") // the accents that decomposing left behind (é = e + a mark)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug === "" ? "action" : slug;
}

// Tomorrow at 08:00 local, where a new action starts.
function tomorrowMorning(now: Date): { date: string; time: string } {
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { date: ymd(t), time: "08:00" };
}

/** The form of a new action: delivers tomorrow at 08:00, runs once, 10 minutes of lead, no limit, no retries. */
export function blankForm(now: Date): ActionForm {
  const first = tomorrowMorning(now);
  return {
    id: "",
    name: "",
    role: "",
    instructions: "",
    task: "",
    tools: [],
    deliverDate: first.date,
    deliverTime: first.time,
    lead: DEFAULT_LEAD,
    repeat: false,
    every: DAILY,
    retries: 0,
    limitMinutes: "",
    onMissed: "ask",
  };
}

/** The form of an existing action: its next delivery as a date and time (a finished one-shot has none, so it starts at tomorrow 08:00), and every other setting as stored. */
export function formFromAction(a: ScheduledAction, now: Date): ActionForm {
  const next = localParts(a.nextDeliverAt) ?? tomorrowMorning(now);
  return {
    id: a.id,
    name: a.name,
    role: a.role ?? "",
    instructions: a.instructions,
    task: a.task,
    tools: [...a.tools],
    deliverDate: next.date,
    deliverTime: next.time,
    lead: parseSpan(a.schedule.startCookingInAdvance, DEFAULT_LEAD),
    repeat: Boolean(a.schedule.repeatEvery),
    every: parseSpan(a.schedule.repeatEvery, DAILY),
    retries: a.schedule.retries ?? 0,
    limitMinutes:
      a.timeoutMs === undefined
        ? ""
        : String(Math.round((a.timeoutMs / 60_000) * 100) / 100),
    onMissed: a.schedule.onMissed ?? "ask",
  };
}

const sameTools = (a: string[], b: string[]): boolean =>
  a.length === b.length &&
  [...a].sort().join("\n") === [...b].sort().join("\n");

/** True when two forms say the same thing (tools in any order, lengths of time by value). The page compares the form with the one it opened with, so even an invalid edit (a delivery in the past) counts as an edit that can be discarded. */
export function formsEqual(a: ActionForm, b: ActionForm): boolean {
  return (
    a.id === b.id &&
    a.name.trim() === b.name.trim() &&
    a.role.trim() === b.role.trim() &&
    a.instructions.trim() === b.instructions.trim() &&
    a.task.trim() === b.task.trim() &&
    sameTools(a.tools, b.tools) &&
    a.deliverDate === b.deliverDate &&
    a.deliverTime === b.deliverTime &&
    spanString(a.lead) === spanString(b.lead) &&
    a.repeat === b.repeat &&
    spanString(a.every) === spanString(b.every) &&
    a.retries === b.retries &&
    a.limitMinutes.trim() === b.limitMinutes.trim() &&
    a.onMissed === b.onMissed
  );
}

/** The user's time limit in minutes as milliseconds; undefined for none or a value that is not a positive number. */
function limitMs(minutes: string): number | undefined {
  const n = Number(minutes);
  return minutes.trim() !== "" && Number.isFinite(n) && n > 0
    ? Math.round(n * 60_000)
    : undefined;
}

/** What the form cannot say because the SDK cannot unsay it: a repeat, a time limit and an "if missed" choice, once set, can be changed but not removed. */
export function cannotRemove(
  original: ScheduledAction,
  form: ActionForm,
): { repeat: boolean; limit: boolean; onMissed: boolean } {
  return {
    repeat: Boolean(original.schedule.repeatEvery) && !form.repeat,
    limit:
      original.timeoutMs !== undefined &&
      limitMs(form.limitMinutes) === undefined,
    onMissed:
      original.schedule.onMissed !== undefined && form.onMissed === "ask",
  };
}

/** The fields that are wrong in the form, by field, in the user's words (an empty object when all is well). The SDK still has the last word and lists anything this does not catch. */
export function validateForm(
  form: ActionForm,
  mode:
    | { kind: "create" }
    | { kind: "edit"; original: ScheduledAction; base: ActionForm },
  now: Date,
): Record<string, string> {
  const bad: Record<string, string> = {};
  // A new action needs only a task: the name is made from it and the system prompt has a default. An existing one keeps both.
  if (mode.kind === "edit" && form.name.trim() === "")
    bad.name = "Give it a name.";
  else if (form.name.trim().length > NAME_MAX)
    bad.name = `A name is at most ${NAME_MAX} characters.`;
  if (mode.kind === "edit" && form.instructions.trim() === "")
    bad.instructions = "Say how the sub agent should behave.";
  if (form.task.trim() === "") bad.task = "Say what it should do on each run.";

  const base = mode.kind === "edit" ? mode.base : undefined;
  const deliveryChanged =
    base === undefined ||
    base.deliverDate !== form.deliverDate ||
    base.deliverTime !== form.deliverTime;
  if (deliveryChanged) {
    const at = deliveryAt(form.deliverDate, form.deliverTime);
    if (!at) bad.deliver = "Pick a valid date and time.";
    else if (at.getTime() <= now.getTime())
      bad.deliver = "That time is already past.";
  }

  if (form.lead.hours > 23 || form.every.hours > 23)
    bad.lead = "Hours go from 0 to 23.";
  else if (form.lead.minutes > 59 || form.every.minutes > 59)
    bad.lead = "Minutes go from 0 to 59.";
  if (form.repeat) {
    if (spanMinutes(form.every) === 0)
      bad.every = "The gap must be longer than zero.";
    else if (
      bad.lead === undefined &&
      spanMinutes(form.lead) >= spanMinutes(form.every)
    )
      bad.lead = "The lead time must be shorter than the repeat gap.";
  }

  if (
    !Number.isInteger(form.retries) ||
    form.retries < 0 ||
    form.retries > RETRIES_MAX
  )
    bad.retries = `A whole number from 0 to ${RETRIES_MAX}.`;
  if (
    form.limitMinutes.trim() !== "" &&
    limitMs(form.limitMinutes) === undefined
  )
    bad.limit = "A number of minutes above 0, or leave it empty.";

  if (mode.kind === "edit") {
    const no = cannotRemove(mode.original, form);
    if (no.repeat)
      bad.every =
        "A repeat cannot be removed once set; change the gap or delete the action.";
    if (no.limit && bad.limit === undefined)
      bad.limit = "A time limit cannot be removed once set; set a longer one.";
    if (no.onMissed)
      bad.onMissed =
        "Once chosen, it can be changed to skip or run, not back to waiting.";
  }
  return bad;
}

/** What a helper is told when the user did not write a system prompt of their own. */
export const DEFAULT_SYSTEM_PROMPT =
  "You complete one task on a schedule. Do the task and reply with the finished result only: no preamble, no follow-up questions, no offers of more help.";

// Words a name should not end on ("Write a haiku about the" reads as cut off).
const WEAK_END = new Set([
  "a",
  "an",
  "the",
  "of",
  "to",
  "about",
  "for",
  "in",
  "on",
  "at",
  "and",
  "or",
  "with",
  "by",
  "from",
  "as",
  "is",
  "that",
  "my",
  "your",
  "our",
]);

/** A name made from a task: its first few words, capitalised, not ending on a word like "the", at most 48 characters. */
export function autoName(task: string): string {
  const words = task.trim().replace(/\s+/g, " ").split(" ").slice(0, 5);
  while (
    words.length > 1 &&
    WEAK_END.has((words.at(-1) ?? "").replace(/[.,;:!?]+$/, "").toLowerCase())
  )
    words.pop();
  const joined = words.join(" ").replace(/[.,;:!?]+$/, "");
  const cut = joined.length > 48 ? `${joined.slice(0, 47).trimEnd()}…` : joined;
  return cut === ""
    ? "Scheduled task"
    : cut.charAt(0).toUpperCase() + cut.slice(1);
}

/** The body for a new action. The name is the one typed or made from the task, the system prompt the one typed or the default, the id the one typed or made from the name. */
export function buildCreate(
  form: ActionForm,
  now: Date,
): ScheduledInput | undefined {
  const delivery = deliverySpec(form.deliverDate, form.deliverTime, now);
  if (!delivery) return undefined;
  const limit = limitMs(form.limitMinutes);
  const name = form.name.trim() || autoName(form.task);
  return {
    ...(form.role.trim() ? { role: form.role.trim() } : {}),
    instructions: form.instructions.trim() || DEFAULT_SYSTEM_PROMPT,
    task: form.task.trim(),
    tools: form.tools,
    ...(limit === undefined ? {} : { timeoutMs: limit }),
    scheduled_action: {
      id: form.id.trim() || slugify(name),
      name,
      ...delivery,
      startCookingInAdvance: spanString(form.lead),
      ...(form.repeat ? { repeatEvery: spanString(form.every) } : {}),
      ...(form.retries > 0 ? { retries: form.retries } : {}),
      ...(form.onMissed === "ask" ? {} : { onMissed: form.onMissed }),
    },
  };
}

/** The patch for an edited action: ONLY the fields that differ from the form it opened with (`base`), and the names of the settings it touches (empty = nothing to send). Delivery date and time are sent only when changed, because the SDK counts them from today; a delivery that is not valid is not sent (the form shows why). */
export function buildPatch(
  base: ActionForm,
  form: ActionForm,
  now: Date,
): { patch: ScheduledPatch; changed: string[] } {
  const patch: ScheduledPatch = {};
  const schedule: NonNullable<ScheduledPatch["scheduled_action"]> = {};
  const changed: string[] = [];

  if (form.name.trim() !== base.name.trim()) {
    schedule.name = form.name.trim();
    changed.push("name");
  }
  if (form.role.trim() !== base.role.trim()) {
    patch.role = form.role.trim();
    changed.push("role");
  }
  if (form.instructions.trim() !== base.instructions.trim()) {
    patch.instructions = form.instructions.trim();
    changed.push("system prompt");
  }
  if (form.task.trim() !== base.task.trim()) {
    patch.task = form.task.trim();
    changed.push("task");
  }
  if (!sameTools(form.tools, base.tools)) {
    patch.tools = form.tools;
    changed.push("tools");
  }
  if (form.limitMinutes.trim() !== base.limitMinutes.trim()) {
    const ms = limitMs(form.limitMinutes);
    if (ms !== undefined) {
      patch.timeoutMs = ms;
      changed.push("time limit");
    }
  }
  if (
    form.deliverDate !== base.deliverDate ||
    form.deliverTime !== base.deliverTime
  ) {
    const delivery = deliverySpec(form.deliverDate, form.deliverTime, now);
    if (delivery) {
      schedule.timeToDeliver = delivery.timeToDeliver;
      schedule.meridiem = delivery.meridiem;
      changed.push("delivery time");
    }
  }
  if (spanString(form.lead) !== spanString(base.lead)) {
    schedule.startCookingInAdvance = spanString(form.lead);
    changed.push("lead time");
  }
  if (
    form.repeat &&
    (!base.repeat || spanString(form.every) !== spanString(base.every))
  ) {
    schedule.repeatEvery = spanString(form.every);
    changed.push("repeat");
  }
  if (form.retries !== base.retries) {
    schedule.retries = form.retries;
    changed.push("retries");
  }
  if (form.onMissed !== base.onMissed && form.onMissed !== "ask") {
    schedule.onMissed = form.onMissed;
    changed.push("if missed");
  }
  if (Object.keys(schedule).length > 0) patch.scheduled_action = schedule;
  return { patch, changed };
}

// ------------------------------------------------------------------ plain words

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
export const WEEKDAY_NAMES: readonly string[] = WEEKDAYS;

/** How often, as the page offers it: once, every day, every week, or a gap of its own. */
export type Frequency = "once" | "daily" | "weekly" | "custom";

/** Which of the four a form says. */
export function frequencyOf(form: ActionForm): Frequency {
  if (!form.repeat) return "once";
  const minutes = spanMinutes(form.every);
  if (minutes === 1440) return "daily";
  if (minutes === 10080) return "weekly";
  return "custom";
}

/** The form with another frequency chosen. Switching to "custom" keeps the gap it had (a day, at first), so the fields show something sensible. */
export function withFrequency(
  form: ActionForm,
  frequency: Frequency,
): ActionForm {
  if (frequency === "once") return { ...form, repeat: false };
  if (frequency === "daily")
    return { ...form, repeat: true, every: { days: 1, hours: 0, minutes: 0 } };
  if (frequency === "weekly")
    return { ...form, repeat: true, every: { days: 7, hours: 0, minutes: 0 } };
  return { ...form, repeat: true, every: form.repeat ? form.every : DAILY };
}

/** The weekday (0 = Sunday) of a `YYYY-MM-DD` date; undefined when it is not one. */
export function weekdayOf(date: string): number | undefined {
  return localDate(date, "12:00")?.getDay();
}

/** The next date (`YYYY-MM-DD`) that falls on `weekday` and is still ahead at `time` (today counts while that time has not passed). */
export function nextWeekdayDate(
  now: Date,
  weekday: number,
  time: string,
): string {
  for (let ahead = 0; ahead < 8; ahead++) {
    const day = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + ahead,
    );
    if (day.getDay() !== weekday) continue;
    const at = localDate(ymd(day), time);
    if (at && at.getTime() > now.getTime()) return ymd(day);
  }
  return ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
}

// "today", "tomorrow", "yesterday" or "Mon, Dec 14" (with the year when it is not this year).
function dayWord(day: Date, now: Date): string {
  const a = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((a - b) / 86_400_000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  return day.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

const timeOfDay = (d: Date): string =>
  d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** A moment as "Tomorrow at 8:00 AM" / "Mon, Dec 14 at 9:00 AM"; `–` when there is none. `inSentence` keeps "today" and "tomorrow" lowercase, for use in the middle of a line. */
export function friendlyWhen(
  iso: string | null | undefined,
  now: Date,
  options: { inSentence?: boolean } = {},
): string {
  const at = momentOf(iso);
  if (!at) return "–";
  const word = dayWord(at, now);
  const day = options.inSentence
    ? word
    : `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
  return `${day} at ${timeOfDay(at)}`;
}

/** How often and when, in one line: "Every day at 8:00 AM", "Every Monday at 9:00 AM", "Once, tomorrow at 8:00 AM". */
export function describeSchedule(
  parts: { first: Date | undefined; every: Span | undefined },
  now: Date,
): string {
  const { first, every } = parts;
  if (!first) return every ? repeatLabel(spanString(every)) : "Runs once";
  if (!every || spanMinutes(every) === 0)
    return `Once, ${dayWord(first, now)} at ${timeOfDay(first)}`;
  const minutes = spanMinutes(every);
  const when =
    minutes === 1440
      ? "Every day"
      : minutes === 10080
        ? `Every ${WEEKDAYS[first.getDay()]}`
        : repeatLabel(spanString(every)).replace(/^every/, "Every");
  return `${when} at ${timeOfDay(first)}`;
}

/** The sentence a form says, with when it starts: "Every day at 8:00 AM, starting tomorrow". */
export function scheduleSentence(form: ActionForm, now: Date): string {
  const first = deliveryAt(form.deliverDate, form.deliverTime);
  const line = describeSchedule(
    { first, every: form.repeat ? form.every : undefined },
    now,
  );
  return first && form.repeat
    ? `${line}, starting ${dayWord(first, now)}`
    : line;
}

/** The schedule of a stored action in one line, for the list and the overview. */
export function actionSchedule(action: ScheduledAction, now: Date): string {
  const first =
    momentOf(action.nextDeliverAt) ?? momentOf(action.lastRun?.deliverAt);
  const every = action.schedule.repeatEvery
    ? parseSpan(action.schedule.repeatEvery, DAILY)
    : undefined;
  return describeSchedule({ first, every }, now);
}

/** A starting point for a new action: something useful that needs no live data (a helper cannot browse the web yet). */
export interface Template {
  id: string;
  title: string;
  name: string;
  task: string;
  frequency: Frequency;
  time: string;
  /** For a weekly one: 0 = Sunday. */
  weekday?: number;
}

export const TEMPLATES: readonly Template[] = [
  {
    id: "quote",
    title: "A quote each morning",
    name: "Morning quote",
    task: "Write one short, original motivational quote for today. Reply with the quote only.",
    frequency: "daily",
    time: "08:00",
  },
  {
    id: "week-plan",
    title: "Plan my week",
    name: "Weekly planning checklist",
    task: "Write a short checklist (six to eight items) for planning the week ahead: the main priorities, a look at the calendar, loose ends to close, and one thing to look forward to.",
    frequency: "weekly",
    time: "09:00",
    weekday: 1,
  },
  {
    id: "reflect",
    title: "Evening reflection",
    name: "Evening reflection",
    task: "Write three short reflection questions for the end of the day, one sentence each. Vary them from day to day.",
    frequency: "daily",
    time: "21:00",
  },
  {
    id: "word",
    title: "Word of the day",
    name: "Word of the day",
    task: "Pick an interesting English word and give its meaning, one example sentence and a line on its origin. Choose a different word each day.",
    frequency: "daily",
    time: "07:30",
  },
];

/** When a template runs, in words: "Every day at 8:00 AM", "Every Monday at 9:00 AM". */
export function templateWhen(template: Template): string {
  const [hours, minutes] = template.time.split(":").map(Number);
  const time = timeOfDay(new Date(2000, 0, 1, hours ?? 0, minutes ?? 0));
  if (template.frequency === "weekly")
    return `Every ${WEEKDAYS[template.weekday ?? 1]} at ${time}`;
  if (template.frequency === "daily") return `Every day at ${time}`;
  return `Once, at ${time}`;
}

/** The form of a new action started from a template. */
export function formFromTemplate(template: Template, now: Date): ActionForm {
  const blank = blankForm(now);
  const form: ActionForm = {
    ...withFrequency(blank, template.frequency),
    name: template.name,
    task: template.task,
    deliverTime: template.time,
  };
  if (template.weekday !== undefined)
    return {
      ...form,
      deliverDate: nextWeekdayDate(now, template.weekday, template.time),
    };
  // today if the time is still ahead, otherwise tomorrow
  const today = localDate(ymd(now), template.time);
  return today && today.getTime() > now.getTime()
    ? { ...form, deliverDate: ymd(now) }
    : form;
}
