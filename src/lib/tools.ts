// How a tool call is shown in the chat: its arguments and result as bounded text, and a title and detail in the user's words. Pure, shared by the server (which builds
// the call info) and the page (which draws it).
import type { ToolCallInfo } from "./protocol";
import { RESEARCH_TOOL } from "./research";

/** The name of the code mode tool (server/code-mode.ts): the model writes a program that calls the chat's other tools. */
export const CODE_TOOL = "run_code";

/** A result is shown in the chat, so a huge one is cut (the model still got all of it). */
export const RESULT_MAX = 8000;
/** A long string inside the arguments (a whole document) is cut the same way. */
export const ARG_STRING_MAX = 2000;

/** Text cut to `max` characters with a note, or as it is when it fits. */
export function clipText(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n… (${text.length - max} more characters not shown)`;
}

/** The arguments with every long string cut; a copy, never the model's own object. */
export function clipArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const clip = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return clipText(value, ARG_STRING_MAX);
    if (depth > 6 || value === null || typeof value !== "object") return value;
    if (Array.isArray(value))
      return value.slice(0, 100).map((v) => clip(v, depth + 1));
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, clip(v, depth + 1)]),
    );
  };
  return clip(args ?? {}, 0) as Record<string, unknown>;
}

/** A tool's result as text: a string as it is, anything else as indented JSON; cut when long. */
export function resultText(result: unknown): string {
  let text: string;
  if (typeof result === "string") text = result;
  else if (result === undefined) text = "";
  else {
    try {
      text = JSON.stringify(result, null, 2) ?? String(result);
    } catch {
      text = String(result);
    }
  }
  return clipText(text, RESULT_MAX);
}

/** What a row says when its call is not simply done; a call that worked says nothing (its time is shown instead). */
export function statusWord(status: ToolCallInfo["status"]): string | undefined {
  return status === "running"
    ? "running…"
    : status === "error"
      ? "failed"
      : status === "stopped"
        ? "stopped"
        : undefined;
}

/** Which icon a tool row wears. */
export type ToolIcon =
  | "tool"
  | "globe"
  | "clock"
  | "research"
  | "file"
  | "terminal";

/** What the chat says about one call: a fixed name, the call in one line, and a state that the row draws on its own (running, failed, stopped). */
export interface ToolSummary {
  /** The tool's name as the reader knows it: "Schedule", "Clock", "Deep research". The same while it runs and after. */
  name: string;
  icon: ToolIcon;
  /** The call in one quiet line: what it was asked ("Create “Daily brief” · next run Dec 12, 7:00 AM", the research brief, a time). */
  query: string;
  /** The scheduled action this call made or changed, so the chat can link to it. */
  actionId?: string;
}

// The result of a scheduled_actions call as an object, when it is JSON that was not cut.
function parsed(
  result: string | undefined,
): Record<string, unknown> | undefined {
  if (!result) return undefined;
  try {
    const value: unknown = JSON.parse(result);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

// "Dec 12, 7:00 AM" from a stored local time `2026-12-12T07:00:00`.
function when(iso: unknown): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str(iso) ?? "");
  if (!m) return undefined;
  const at = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
  );
  return at.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// How often, from the stored schedule: "every day", "every 7 days"; undefined for a one-shot.
function every(schedule: unknown): string | undefined {
  const gap = str(
    (schedule as { repeatEvery?: unknown } | undefined)?.repeatEvery,
  );
  const m = /^(\d+):(\d+):(\d+)$/.exec(gap ?? "");
  if (!m) return undefined;
  const [d, h, min] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const part = (n: number, unit: string): string[] =>
    n > 0 ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : [];
  const words = [
    ...part(d, "day"),
    ...part(h, "hour"),
    ...part(min, "minute"),
  ].join(" ");
  return words.startsWith("1 ") && !words.includes(" ", 2)
    ? `every ${words.slice(2)}`
    : `every ${words}`;
}

// What each command of scheduled_actions is called in a row.
const SCHEDULE_VERBS: Record<string, string> = {
  create: "Create",
  update: "Update",
  delete: "Delete",
  run_now: "Run now",
  skip: "Skip",
  get: "Open",
  list: "List actions",
};

// The argument that says most about a call of a tool this app knows nothing about: an address, a path, a query...
const SUMMARY_KEYS = [
  "query",
  "url",
  "path",
  "command",
  "task",
  "name",
  "id",
  "text",
];

/** A call in one line, from its arguments alone; empty when there is nothing short to say. */
export function summarizeArgs(args: Record<string, unknown>): string {
  for (const key of SUMMARY_KEYS) {
    const value = str(args[key]);
    if (value) return oneLine(value, 160);
  }
  return "";
}

// A text on one line, cut to `max` characters.
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

const LABELS: Record<string, { name: string; icon: ToolIcon }> = {
  get_datetime: { name: "Clock", icon: "clock" },
  scheduled_actions: { name: "Schedule", icon: "clock" },
  web_search: { name: "Web search", icon: "globe" },
  web_fetch: { name: "Fetch page", icon: "globe" },
  subagents: { name: "Sub Agent", icon: "tool" },
};

// What each file tool is called in a row. The app's tools are now `read_file`, `write_file` and `edit_file` (listing, searching, moving and deleting go through `bash`); the other four
// stay here so a chat saved while they existed still draws its rows.
export const FILE_LABELS: Record<string, string> = {
  list_files: "List files",
  read_file: "Read file",
  write_file: "Write file",
  edit_file: "Edit file",
  search_files: "Search files",
  move_path: "Move",
  delete_path: "Delete",
};

/** What a tool that asks is called on its button ("Always allow “Write file”"). */
export const approvalLabel = (tool: string): string =>
  FILE_LABELS[tool] ??
  (tool === "bash" ? "Run command" : tool === CODE_TOOL ? "Run code" : tool);

/** A call as a row of the tool block: its name, its icon, and the call in one line. The row's state (running, failed, stopped) and time are drawn from the call itself. */
export function describeTool(call: ToolCallInfo): ToolSummary {
  const failed = call.status === "error";
  const finished = call.status === "done";

  if (call.name === RESEARCH_TOOL)
    return {
      name: "Deep research",
      icon: "research",
      query: oneLine(str(call.args.task) ?? "", 200),
    };

  if (call.name === "get_datetime")
    return {
      name: "Clock",
      icon: "clock",
      query: finished && call.result ? oneLine(call.result, 120) : "",
    };

  if (call.name === "scheduled_actions") {
    const command = str(call.args.command) ?? "";
    const given = str(
      (call.args.scheduled_action as { name?: unknown } | undefined)?.name,
    );
    const record = parsed(call.result);
    const name = str(record?.name) ?? given;
    const id = str(record?.id) ?? str(call.args.id);
    const verb = SCHEDULE_VERBS[command] ?? "";
    const subject = command === "list" ? "" : name ? `“${name}”` : (id ?? "");
    // Once it has worked, what the result says: when it first runs and how often.
    const detail =
      finished &&
      record &&
      ["create", "update", "run_now", "skip"].includes(command)
        ? [
            when(record.nextDeliverAt)
              ? `next run ${when(record.nextDeliverAt)}`
              : undefined,
            every(record.schedule),
          ]
            .filter(Boolean)
            .join(" · ")
        : "";
    return {
      name: "Schedule",
      icon: "clock",
      query: [[verb, subject].filter(Boolean).join(" "), detail]
        .filter(Boolean)
        .join(" · "),
      ...(!failed && id && command !== "delete" ? { actionId: id } : {}),
    };
  }

  // The Main Agent's own sub agents: what it started, asked, or closed, by the name it gave (the SDK adds a random tail to the id it returns: "pricing-1a2b3c4d").
  if (call.name === "subagents") {
    const command = str(call.args.command) ?? "";
    const named = (v: unknown): string => {
      const who = str(v)?.replace(/-[0-9a-f]{8}$/i, "");
      return who ? `“${who}”` : "";
    };
    const task = str(call.args.task);
    const line = (verb: string, who: string): string =>
      [[verb, who].filter(Boolean).join(" "), task ? oneLine(task, 140) : ""]
        .filter(Boolean)
        .join(" · ");
    const query =
      command === "spawn"
        ? line("Start", named(call.args.name))
        : command === "message"
          ? line("Ask", named(call.args.id))
          : command === "steer"
            ? line("Steer", named(call.args.id))
            : command === "close"
              ? line("Close", named(call.args.id))
              : command === "list"
                ? "List sub agents"
                : summarizeArgs(call.args);
    return { name: "Sub Agent", icon: "tool", query };
  }

  // Code mode: the first line of the code that was sent (the whole of it is in the Request box), marked when it is the session that reads the computer's files or starts over.
  if (call.name === CODE_TOOL) {
    const first =
      (str(call.args.code) ?? "")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l !== "" && !l.startsWith("//")) ?? "";
    const marks = `${call.args.reset === true ? "new session · " : ""}${call.args.files === true ? "reads files · " : ""}`;
    return {
      name: "Run code",
      icon: "terminal",
      query: oneLine(`${marks}${first}`, 160),
    };
  }

  // The bash tool: the command itself, on one line.
  if (call.name === "bash")
    return {
      name: "Run command",
      icon: "terminal",
      query: oneLine(str(call.args.command) ?? "", 160),
    };

  // The file tools of a project: what was touched, in the project's own paths.
  const fileName = FILE_LABELS[call.name];
  if (fileName) {
    const a = call.args;
    const where = str(a.path);
    const query =
      call.name === "move_path"
        ? `${str(a.from) ?? ""} → ${str(a.to) ?? ""}`
        : call.name === "search_files"
          ? `“${str(a.pattern) ?? ""}”${where ? ` in ${where}` : ""}${str(a.glob) ? ` (${str(a.glob)})` : ""}`
          : (where ?? (call.name === "list_files" ? "the project folder" : ""));
    return { name: fileName, icon: "file", query: oneLine(query, 160) };
  }

  const known = LABELS[call.name];
  return {
    name: known?.name ?? call.name,
    icon: known?.icon ?? "tool",
    query: summarizeArgs(call.args),
  };
}
