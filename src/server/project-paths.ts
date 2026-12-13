// Where a path really is, relative to ONE project folder: shared by the file tools (files.ts) and the rules that decide which shell commands run without asking (shell-rules.ts), so the
// two can never disagree about what "inside the project" means. Symbolic links are followed: a link inside the project that points outside it does not open a door.
import fs from "node:fs";
import path from "node:path";

/** True when `target` is `root` or lies under it (a lexical check: no links followed). */
export const isInside = (root: string, target: string): boolean => {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

export type Located =
  | { ok: true; abs: string }
  | { ok: false; why: "outside" | "link" | "broken" };

/**
 * The absolute path that `input` (relative to `cwd`) stands for, checked to be inside the project `real` (its real path) even through links. A path that does not exist yet is checked
 * through its nearest existing parent.
 */
export function locateInside(
  real: string,
  cwd: string,
  input: string,
): Located {
  const wanted = input.trim() === "" ? "." : input.trim();
  const abs = path.resolve(cwd, wanted);
  if (!isInside(real, abs)) return { ok: false, why: "outside" };
  let probe = abs;
  for (;;) {
    try {
      fs.lstatSync(probe);
      break;
    } catch {
      const up = path.dirname(probe);
      if (up === probe) break;
      probe = up;
    }
  }
  let there: string;
  try {
    there = fs.realpathSync(probe);
  } catch {
    return { ok: false, why: "broken" };
  }
  if (!isInside(real, there)) return { ok: false, why: "link" };
  return { ok: true, abs: path.join(there, path.relative(probe, abs)) };
}
