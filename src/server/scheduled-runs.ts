// Reads the run files of scheduled actions. Each run is one Markdown file, `<home>/scheduled/<action id>/<date>.md`: a header between two `---` lines (status, times,
// model, exact spending), then the worker's result. The format is a documented contract of the SDK, so plain file reading is enough.
import * as fs from "node:fs";
import * as path from "node:path";
import type { RunDetail, RunSummary } from "@/lib/schedule";

// An action id as the SDK writes it (lowercase kebab-case with a random tail). It is a folder name: nothing else may reach a path.
const ACTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
// A run file name as the SDK writes it (`27-october-2026.md`, `27-october-2026-2.md`).
const RUN_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
// What a run's saved definition is called (a 12-character hash).
const DEFINITION = /^[0-9a-f]{12}$/;

export const isActionId = (id: string): boolean => ACTION_ID.test(id);
export const isRunFile = (file: string): boolean => RUN_FILE.test(file);

/** A run file's text as header and body; undefined when it is not a run file. */
export function parseRun(
  text: string,
): { header: Record<string, string>; body: string } | undefined {
  const m = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/.exec(text);
  if (!m) return undefined;
  const header: Record<string, string> = {};
  for (const line of (m[1] ?? "").split("\n")) {
    const i = line.indexOf(": ");
    if (i > 0) header[line.slice(0, i)] = line.slice(i + 2);
  }
  return { header, body: m[2] ?? "" };
}

// A finite number from a header value, else undefined.
function num(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

// The first bytes of a file as text (a run header is about 1 KB, so a list never reads the results).
function head(file: string, bytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buffer, 0, bytes, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The run history of one action, newest first (at most `limit`), read from the headers only. An unknown or invalid id has none. */
export function listRuns(home: string, id: string, limit = 100): RunSummary[] {
  if (!isActionId(id)) return [];
  const dir = path.resolve(home, "scheduled", id);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => RUN_FILE.test(n));
  } catch {
    return [];
  }
  const dated = names
    .flatMap((name) => {
      try {
        return [{ name, at: fs.statSync(path.join(dir, name)).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at);
  const out: RunSummary[] = [];
  for (const { name } of dated) {
    if (out.length >= limit) break;
    const text = head(path.join(dir, name), 8192);
    const run = text === undefined ? undefined : parseRun(text);
    if (!run) continue; // not a run file, or unreadable
    const h = run.header;
    const cost = h.costUsd;
    out.push({
      file: name,
      status: h.status ?? "unknown",
      ...(h.startedAt ? { startedAt: h.startedAt } : {}),
      ...(h.finishedAt ? { finishedAt: h.finishedAt } : {}),
      ...(h.deliverAt ? { deliverAt: h.deliverAt } : {}),
      late: h.late === "true",
      ...(h.model ? { model: h.model } : {}),
      ...(num(h.turns) !== undefined ? { turns: num(h.turns) } : {}),
      ...(num(h.tokens) !== undefined ? { tokens: num(h.tokens) } : {}),
      ...(cost === "unknown"
        ? { costUsd: null }
        : num(cost) !== undefined
          ? { costUsd: num(cost) }
          : {}),
      ...(h.error ? { error: h.error } : {}),
    });
  }
  return out;
}

// The saved definition a run header names (`<id>/definitions/<hash>.json`): what the run was built from.
function readDefinition(
  dir: string,
  hash: string | undefined,
): RunDetail["definition"] {
  if (!hash || !DEFINITION.test(hash)) return undefined; // the hash is a file name: nothing else may reach the path
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(dir, "definitions", `${hash}.json`), "utf8"),
    ) as Record<string, unknown>;
    if (
      typeof raw.instructions !== "string" ||
      typeof raw.task !== "string" ||
      !Array.isArray(raw.tools)
    )
      return undefined;
    return {
      ...(typeof raw.role === "string" && raw.role ? { role: raw.role } : {}),
      instructions: raw.instructions,
      task: raw.task,
      tools: raw.tools.filter((t): t is string => typeof t === "string"),
    };
  } catch {
    return undefined;
  }
}

/** One run in full. In: the SDK home, the action's id and name, and the run's file name; out: the run, or an Error that says why not. */
export function readRun(
  home: string,
  action: { id: string; name: string },
  file: string,
): RunDetail {
  if (!isActionId(action.id) || !RUN_FILE.test(file))
    throw new Error(`"${file}" is not a run of "${action.id}".`);
  const dir = path.resolve(home, "scheduled", action.id);
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, file), "utf8");
  } catch {
    throw new Error(`The run file ${file} cannot be read (deleted or moved).`);
  }
  const run = parseRun(text);
  if (!run) throw new Error(`${file} is not a run file.`);
  const definition = readDefinition(dir, run.header.definition);
  return {
    id: action.id,
    name: action.name,
    file,
    ...run,
    ...(definition ? { definition } : {}),
  };
}
