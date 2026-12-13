// Which shell commands may run without asking. This is an ALLOW-list: a command runs on its own only when every part of it is a known read-only program, written in a plain form (no
// expansions, no redirects to files, no wildcards), whose file arguments all stay inside the project folder (links followed). Anything else, including everything this file does not
// understand, is shown to the person first. The person can also teach it: an exact command they approved "always" is remembered per project (allowlist.ts) and runs on its own next time.
//
// This is a convenience that keeps harmless reads from asking, NOT a sandbox: it reads the command's text, and text can be written in ways nobody anticipated. That is why it only
// ever says "yes" to a short list of programs in a strict form, and says "ask" to everything else.
import fs from "node:fs";
import { locateInside } from "./project-paths";

export interface CommandCheck {
  /** Runs without asking. */
  auto: boolean;
  /** Why it is shown to the person, when `auto` is false. */
  reason?: string;
  /** The person may teach the allow-list this exact command ("always allow"). False for commands that stay a question every time. */
  learnable: boolean;
  /** What made it run on its own. */
  source?: "learned" | "built-in";
}

// ----------------------------------------------------------------------------- reading the command

interface Word {
  text: string;
  /** An unquoted `*`, `?` or `[`: the shell would expand it into file names. */
  glob: boolean;
}
type Op = "|" | "&&" | "||" | ";";
type Part = { word: Word } | { op: Op };

const SINK = /^>>?\s*\/dev\/null(?![\w/.-])/;
const SOURCE = /^<\s*\/dev\/null(?![\w/.-])/;
const DUP = /^>&[12](?!\w)/;

// Splits a command line into words and the four operators `|`, `&&`, `||`, `;`. Anything that could make the shell do something this file cannot see (substitution, variables,
// backslashes, subshells, brace or tilde expansion, background jobs, comments, redirects other than to /dev/null) is refused, so the caller asks the person.
function tokenize(src: string): { parts: Part[] } | { error: string } {
  const parts: Part[] = [];
  let buf = "";
  let has = false;
  let glob = false;
  const flush = (): void => {
    if (has) parts.push({ word: { text: buf, glob } });
    buf = "";
    has = false;
    glob = false;
  };
  const op = (o: Op): void => {
    flush();
    parts.push({ op: o });
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return { error: "it has an unfinished quote" };
      buf += src.slice(i + 1, end);
      has = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let text = "";
      for (;;) {
        const d = src[j];
        if (d === undefined) return { error: "it has an unfinished quote" };
        if (d === '"') break;
        if (d === "$" || d === "`" || d === "\\")
          return {
            error: "it expands something inside double quotes ($, ` or \\)",
          };
        text += d;
        j++;
      }
      buf += text;
      has = true;
      i = j + 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flush();
      i++;
      continue;
    }
    if (c === "\n") {
      op(";");
      i++;
      continue;
    }
    if (c === "|") {
      if (src[i + 1] === "|") {
        op("||");
        i += 2;
      } else {
        op("|");
        i++;
      }
      continue;
    }
    if (c === "&") {
      if (src[i + 1] !== "&")
        return { error: "it starts a background job (&)" };
      op("&&");
      i += 2;
      continue;
    }
    if (c === ";") {
      if (src[i + 1] === ";") return { error: "it uses ;;" };
      op(";");
      i++;
      continue;
    }
    if (c === ">" || c === "<") {
      // a lone digit just before it names the stream (2>&1)
      if (has && /^\d$/.test(buf)) {
        buf = "";
        has = false;
      } else flush();
      const rest = src.slice(i);
      const hit = SINK.exec(rest) ?? SOURCE.exec(rest) ?? DUP.exec(rest);
      if (!hit) return { error: "it redirects input or output (<, >)" };
      i += hit[0].length;
      continue;
    }
    if (c === "$" || c === "`" || c === "\\")
      return { error: "it uses an expansion or an escape ($, ` or \\)" };
    if (c === "(" || c === ")" || c === "{" || c === "}")
      return { error: "it uses a subshell, a group or brace expansion" };
    if (!has && c === "~") return { error: "it uses ~ (the home folder)" };
    if (!has && c === "#") return { error: "it has a comment" };
    if (c === "*" || c === "?" || c === "[") glob = true;
    buf += c;
    has = true;
    i++;
  }
  flush();
  return { parts };
}

interface Segment {
  words: Word[];
}

// The commands of a line, in order. A line is well formed when no command is empty; a trailing `;` is fine, a trailing `|`, `&&` or `||` is not.
function segments(parts: Part[]): Segment[] | { error: string } {
  const out: Segment[] = [];
  let current: Word[] = [];
  let last: Op | undefined;
  for (const part of parts) {
    if ("word" in part) {
      current.push(part.word);
      last = undefined;
      continue;
    }
    if (current.length === 0) return { error: "it has an empty command" };
    out.push({ words: current });
    current = [];
    last = part.op;
  }
  if (current.length > 0) out.push({ words: current });
  else if (last !== undefined && last !== ";")
    return { error: "it ends in an operator" };
  return out.length === 0 ? { error: "it is empty" } : out;
}

// ----------------------------------------------------------------------------- the allow-list

interface Spec {
  /** Which words name files: all non-flag words, all but the first (a pattern comes first), the start points of `find`, or none. */
  files: "all" | "skipFirst" | "find" | "none";
  /** At most this many file words (a program whose last file is written to). */
  maxFiles?: number;
  /** A flag (or `find` predicate) that writes, runs another program or follows links out of the folder. */
  bad?: (flag: string) => boolean;
}

const cluster = (flag: string): string =>
  flag.startsWith("--") ? "" : flag.slice(1);
const longIs = (flag: string, name: string): boolean =>
  flag === `--${name}` || flag.startsWith(`--${name}=`);

const grepBad = (f: string): boolean =>
  /R/.test(cluster(f)) || longIs(f, "dereference-recursive");

const SPECS: Record<string, Spec> = {
  cat: { files: "all" },
  ls: { files: "all" },
  head: { files: "all" },
  tail: {
    files: "all",
    bad: (f) => /[fF]/.test(cluster(f)) || longIs(f, "follow"),
  },
  wc: { files: "all" },
  nl: { files: "all" },
  tac: { files: "all" },
  stat: { files: "all" },
  du: { files: "all" },
  file: { files: "all", bad: (f) => /[Cm]/.test(cluster(f)) },
  md5sum: { files: "all" },
  sha1sum: { files: "all" },
  sha256sum: { files: "all" },
  realpath: { files: "all" },
  readlink: { files: "all" },
  diff: {
    files: "all",
    bad: (f) => /[rR]/.test(cluster(f)) || longIs(f, "recursive"),
  },
  sort: {
    files: "all",
    bad: (f) =>
      /o/.test(cluster(f)) ||
      longIs(f, "output") ||
      longIs(f, "compress-program"),
  },
  // the second file of `uniq` is written to
  uniq: { files: "all", maxFiles: 1 },
  cut: { files: "all" },
  tr: { files: "none" },
  grep: { files: "skipFirst", bad: grepBad },
  egrep: { files: "skipFirst", bad: grepBad },
  fgrep: { files: "skipFirst", bad: grepBad },
  rg: {
    files: "skipFirst",
    bad: (f) =>
      longIs(f, "pre") ||
      longIs(f, "pre-glob") ||
      longIs(f, "hostname-bin") ||
      longIs(f, "follow") ||
      longIs(f, "search-zip") ||
      /[Lz]/.test(cluster(f)),
  },
  jq: { files: "skipFirst" },
  find: {
    files: "find",
    bad: (f) =>
      [
        "-exec",
        "-execdir",
        "-ok",
        "-okdir",
        "-delete",
        "-fprint",
        "-fprint0",
        "-fprintf",
        "-fls",
        "-L",
        "-follow",
      ].includes(f),
  },
  echo: { files: "none" },
  printf: { files: "none" },
  pwd: { files: "none" },
  true: { files: "none" },
  false: { files: "none" },
  uname: { files: "none" },
  which: { files: "none" },
  basename: { files: "none" },
  dirname: { files: "none" },
  seq: { files: "none" },
};

// `git` subcommands that only read. Each may carry flags, but never one that writes to a file or runs a program.
const GIT_READ = new Set([
  "status",
  "log",
  "diff",
  "show",
  "ls-files",
  "ls-tree",
  "blame",
  "rev-parse",
  "rev-list",
  "describe",
  "shortlog",
  "show-ref",
  "name-rev",
  "merge-base",
]);
const GIT_BAD = (w: string): boolean =>
  longIs(w, "output") ||
  w === "-o" ||
  longIs(w, "ext-diff") ||
  longIs(w, "textconv") ||
  longIs(w, "exec") ||
  longIs(w, "upload-pack") ||
  longIs(w, "open-files-in-pager");

/** Programs the person is never offered to "always allow": they delete, change permissions or ownership, escalate, or end processes. */
const NEVER_LEARN =
  /(^|[\s;&|()`$])(sudo|su|doas|rm|rmdir|shred|dd|mkfs[\w.]*|chmod|chown|chgrp|eval|kill|killall|pkill|reboot|shutdown|poweroff|systemctl|mount|umount)(\s|$)/;

// ----------------------------------------------------------------------------- checking a command

interface Context {
  /** The project's real path. */
  root: string;
  /** Every folder the shell might be in at this point (a `cd` may or may not have happened). */
  cwds: Set<string>;
}

const isFlag = (w: Word): boolean => w.text.startsWith("-") && w.text !== "-";
const hasDotDot = (text: string): boolean => text.split("/").includes("..");

// True when the word, taken as a path from every folder the shell might be in, stays inside the project.
function stays(ctx: Context, text: string): boolean {
  for (const cwd of ctx.cwds)
    if (!locateInside(ctx.root, cwd, text).ok) return false;
  return true;
}

// A word that points somewhere else on its face: absolute, or climbing with `..`.
const wanders = (text: string): boolean =>
  text.startsWith("/") || hasDotDot(text);

// The value glued to a flag: `--file=/etc/x` gives `/etc/x`, `-f/etc/x` gives `/etc/x`.
function stuckValue(flag: string): string {
  if (flag.startsWith("--")) {
    const eq = flag.indexOf("=");
    return eq < 0 ? "" : flag.slice(eq + 1);
  }
  return flag.slice(2);
}

// `grep`/`rg` name their pattern in a flag (-e, -f, --regexp, --file), or have none (`rg --files`): then every plain word is a file.
const namesPattern = (a: Word): boolean =>
  isFlag(a) &&
  (/[ef]$/.test(cluster(a.text)) ||
    longIs(a.text, "regexp") ||
    longIs(a.text, "file") ||
    longIs(a.text, "files"));

function checkSegment(words: Word[], ctx: Context): string | undefined {
  const program = words[0] as Word;
  const args = words.slice(1);
  const name = program.text;
  if (program.glob || name.includes("/"))
    return `\`${name}\` is not a plain program name`;
  for (const a of args)
    if (a.glob)
      return `it uses a wildcard (\`${a.text}\`): name the files, or quote the pattern`;

  if (name === "cd") return checkCd(args, ctx);
  if (name === "git") return checkGit(args, ctx);

  const spec = SPECS[name];
  if (!spec)
    return `\`${name}\` is not on the list of commands that run without asking`;
  const outside = (text: string): string =>
    `\`${text}\` is outside the project folder (or reaches out through a link)`;

  let afterDashes = false;
  // the first plain word of grep, rg and jq is a pattern, unless a flag gave it
  let pattern =
    spec.files === "skipFirst" && !args.some((a) => namesPattern(a));
  // find: the start points come first, then predicates
  let expression = false;
  let files = 0;
  for (const a of args) {
    if (!afterDashes && a.text === "--") {
      afterDashes = true;
      continue;
    }
    if (!afterDashes && isFlag(a)) {
      if (spec.bad?.(a.text)) return `\`${a.text}\` can write or run something`;
      if (spec.files === "find") expression = true;
      if (spec.files !== "none") {
        const stuck = stuckValue(a.text);
        if (stuck && wanders(stuck) && !stays(ctx, stuck))
          return outside(a.text);
      }
      continue;
    }
    if (spec.files === "none") continue;
    if (spec.files === "find" && !afterDashes && a.text === "!") {
      expression = true;
      continue;
    }
    if (pattern) {
      pattern = false;
      if (wanders(a.text) && !stays(ctx, a.text)) return outside(a.text);
      continue;
    }
    const isFile =
      spec.files === "all" ||
      spec.files === "skipFirst" ||
      (spec.files === "find" && !expression);
    if (isFile) {
      files++;
      if (spec.maxFiles !== undefined && files > spec.maxFiles)
        return `\`${name}\` with that many files may write to the last one`;
      if (!stays(ctx, a.text)) return outside(a.text);
    } else if (wanders(a.text) && !stays(ctx, a.text)) return outside(a.text);
  }
  return undefined;
}

// `cd` into a folder of the project. What follows may then be in that folder, or still in the old one (the `cd` may not have happened): both are checked.
function checkCd(args: Word[], ctx: Context): string | undefined {
  if (args.length !== 1 || isFlag(args[0] as Word))
    return "`cd` must name one folder of the project";
  const target = (args[0] as Word).text;
  const next = new Set<string>();
  for (const cwd of ctx.cwds) {
    const found = locateInside(ctx.root, cwd, target);
    if (!found.ok) return `\`cd ${target}\` leaves the project folder`;
    let dir = false;
    try {
      dir = fs.statSync(found.abs).isDirectory();
    } catch {
      // does not exist: the cd would fail
    }
    if (!dir) return `\`${target}\` is not a folder of the project`;
    next.add(found.abs);
  }
  for (const dir of next) ctx.cwds.add(dir);
  return undefined;
}

function checkGit(args: Word[], ctx: Context): string | undefined {
  const sub = args[0];
  if (!sub || isFlag(sub))
    return "`git` options before the command (such as -C or -c) can run other programs";
  const rest = args.slice(1);
  for (const a of args) {
    if (a.glob) return "a wildcard in a git command";
    if (isFlag(a) && GIT_BAD(a.text))
      return `\`${a.text}\` can write or run something`;
    if (!isFlag(a) && wanders(a.text) && !stays(ctx, a.text))
      return `\`${a.text}\` reaches outside the project folder`;
  }
  const word = sub.text;
  if (GIT_READ.has(word)) return undefined;
  const only = (allowed: string[]): boolean =>
    rest.every((a) => allowed.includes(a.text));
  if (
    word === "branch" &&
    only([
      "-a",
      "-r",
      "-v",
      "-vv",
      "--list",
      "--show-current",
      "--all",
      "--remotes",
    ])
  )
    return undefined;
  if (word === "tag" && only(["-l", "--list"])) return undefined;
  if (word === "remote" && only(["-v", "--verbose"])) return undefined;
  if (word === "stash" && rest.length === 1 && rest[0]?.text === "list")
    return undefined;
  return `\`git ${word}\` is not on the list of commands that run without asking`;
}

/**
 * Decides whether a command runs without asking. `root` is the project folder (its real path), `learned` says whether the person already allowed exactly this command here.
 * Pure reading of the text plus a look at the files its arguments name; nothing is run.
 */
export function classifyCommand(
  command: string,
  options: { root: string; learned?: (command: string) => boolean },
): CommandCheck {
  const text = command.trim();
  const learnable = text.length > 0 && !NEVER_LEARN.test(text);
  if (options.learned?.(text))
    return { auto: true, learnable, source: "learned" };
  const refuse = (reason: string): CommandCheck => ({
    auto: false,
    reason,
    learnable,
  });
  const lexed = tokenize(text);
  if ("error" in lexed) return refuse(lexed.error);
  const segs = segments(lexed.parts);
  if ("error" in segs) return refuse(segs.error);
  const ctx: Context = { root: options.root, cwds: new Set([options.root]) };
  for (const seg of segs) {
    const why = checkSegment(seg.words, ctx);
    if (why) return refuse(why);
  }
  return { auto: true, learnable, source: "built-in" };
}

/** Exported for the tests and the tool description: the programs that may run on their own, sorted. */
export const AUTO_PROGRAMS: readonly string[] = [
  ...Object.keys(SPECS),
  "cd",
  "git",
].sort();
