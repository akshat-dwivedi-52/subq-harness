// The commands the person allowed for good, as a list of `command(<words>)` entries (see permission-rules.ts), kept in `<home>/harness/permissions.json`:
//   { "permissions": { "allow": ["command(xargs wc)", "command(bun test)"] } }
// One list for every project. It is taught by "Always allow" on a command question and edited in the Settings card. The file is small and read when it is needed, so an entry added in
// one request or one tab is seen by the next command at once, whichever copy of this module runs it. (The older per-project list of EXACT command lines, allowlist.ts, still works.)
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./json-store";
import {
  formatEntry,
  MAX_ENTRIES,
  matchesPrefix,
  parseEntry,
  problemWith,
} from "./permission-rules";
import { HOME_DIR } from "./subq";

/** An entry the settings card sent cannot be saved: the message says which and why. */
export class PermissionsRejected extends Error {}

export interface PermissionStore {
  readonly file: string;
  /** Every entry, in the order they are kept. */
  list(): string[];
  /** True when the command's words start with a permission's words. */
  matches(words: readonly string[]): boolean;
  /** Teaches prefixes (what "Always allow" derived); returns how many were new. */
  add(prefixes: readonly (readonly string[])[]): number;
  /** Replaces the whole list with what the person edited. Throws `PermissionsRejected` naming the first entry that cannot be saved. */
  replace(entries: unknown): string[];
}

export function createPermissions(home: string): PermissionStore {
  const file = path.join(home, "harness", "permissions.json");

  function read(): string[] {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      const allow = (parsed as { permissions?: { allow?: unknown } } | null)
        ?.permissions?.allow;
      if (!Array.isArray(allow)) return [];
      return allow
        .filter((e): e is string => typeof e === "string" && e.trim() !== "")
        .slice(0, MAX_ENTRIES);
    } catch {
      return [];
    }
  }
  const write = (allow: string[]): void =>
    writeJsonAtomic(file, { permissions: { allow } }, true);

  return {
    file,
    list: read,
    matches(words) {
      for (const entry of read()) {
        const prefix = parseEntry(entry);
        if (prefix && matchesPrefix(prefix, words)) return true;
      }
      return false;
    },
    add(prefixes) {
      const have = read();
      const known = new Set(have);
      let added = 0;
      for (const prefix of prefixes) {
        const entry = formatEntry(prefix);
        if (known.has(entry) || have.length >= MAX_ENTRIES) continue;
        known.add(entry);
        have.push(entry);
        added++;
      }
      if (added > 0) write(have);
      return added;
    },
    replace(entries) {
      if (!Array.isArray(entries))
        throw new PermissionsRejected("The permissions must be a list.");
      const out: string[] = [];
      const seen = new Set<string>();
      entries.forEach((raw, i) => {
        if (typeof raw !== "string")
          throw new PermissionsRejected(`Entry ${i + 1} must be text.`);
        const entry = raw.trim();
        if (entry === "") return;
        const words = parseEntry(entry);
        const why = problemWith(entry);
        if (why) throw new PermissionsRejected(`Line ${i + 1}: ${why}.`);
        // saved in one spelling, so `command(  bun   test )` and `command(bun test)` are one entry
        const clean = formatEntry(words as string[]);
        if (seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
      });
      if (out.length > MAX_ENTRIES)
        throw new PermissionsRejected(
          `At most ${MAX_ENTRIES} permissions can be kept.`,
        );
      write(out);
      return out;
    },
  };
}

export const permissions = createPermissions(HOME_DIR);
