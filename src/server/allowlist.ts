// The commands the person taught the allow-list ("Always allow this command"), kept per project in `<home>/harness/allowlist.json`: { "<project id>": ["npm test", ...] }. A rule is the
// EXACT command line (trimmed), never a pattern: `npm test` does not also allow `npm test && rm -rf x`. The file is small and read when it is needed, so a rule added in one tab or one
// request is seen by the next command at once, whichever copy of this module runs it.
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./json-store";
import { SHELL_LIMITS } from "./shell";
import { HOME_DIR } from "./subq";

/** The most rules one project keeps, so the file cannot grow without end. */
export const MAX_RULES = 200;

export interface CommandRules {
  /** True when this exact command was allowed before. */
  has(command: string): boolean;
  /** Remembers a command; false when it was already there or the list is full. */
  add(command: string): boolean;
  /** Forgets a command; false when it was not there. */
  remove(command: string): boolean;
  /** Every rule of this project, oldest first. */
  list(): string[];
}

type Index = Record<string, string[]>;

const clean = (command: string): string => command.trim();

export function createAllowlist(home: string) {
  const file = path.join(home, "harness", "allowlist.json");

  function read(): Index {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      )
        return {};
      const out: Index = {};
      for (const [id, rules] of Object.entries(parsed)) {
        if (!Array.isArray(rules)) continue;
        const kept = rules.filter(
          (r): r is string =>
            typeof r === "string" &&
            r.trim() !== "" &&
            r.length <= SHELL_LIMITS.commandChars,
        );
        if (kept.length > 0) out[id] = kept.slice(0, MAX_RULES);
      }
      return out;
    } catch {
      return {};
    }
  }

  return {
    /** The rules of one project. */
    forProject(projectId: string): CommandRules {
      return {
        has: (command) => (read()[projectId] ?? []).includes(clean(command)),
        add(command) {
          const rule = clean(command);
          if (rule === "" || rule.length > SHELL_LIMITS.commandChars)
            return false;
          const index = read();
          const rules = index[projectId] ?? [];
          if (rules.includes(rule) || rules.length >= MAX_RULES) return false;
          index[projectId] = [...rules, rule];
          writeJsonAtomic(file, index, true);
          return true;
        },
        remove(command) {
          const rule = clean(command);
          const index = read();
          const rules = index[projectId] ?? [];
          if (!rules.includes(rule)) return false;
          const left = rules.filter((r) => r !== rule);
          if (left.length > 0) index[projectId] = left;
          else delete index[projectId];
          writeJsonAtomic(file, index, true);
          return true;
        },
        list: () => [...(read()[projectId] ?? [])],
      };
    },
    /** Forgets everything taught for a project (it was removed). */
    dropProject(projectId: string): void {
      const index = read();
      if (!(projectId in index)) return;
      delete index[projectId];
      writeJsonAtomic(file, index, true);
    },
  };
}

/** The allow-list of the app's own data folder. */
export const allowlist = createAllowlist(HOME_DIR);
