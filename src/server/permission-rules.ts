// What "Always allow" remembers, and how a remembered permission is matched. A permission is `command(<words>)`: a PREFIX of words. `command(find)` allows any command whose program is `find`,
// `command(bun test)` any command that starts with `bun test`, `command(xargs wc)` any `xargs wc ...`. A line with several commands (`a | b && c`) is taken apart: each command is
// checked on its own, so what is taught from one line also works in the next line that has a different mix.
//
// Pure functions only (no files): the list is kept by permissions.ts. Nothing here makes a command safe: the shell rules (shell-rules.ts) still refuse what they refuse, and a permission only
// ever lifts the "is not on the list of commands that run without asking" question for a program the built-in rules do not know. The words below decide what may be LEARNED.

/** Programs the person is never offered to "always allow": they delete, change permissions or ownership, escalate, or end processes. A plain text match on the whole line. */
export const NEVER_LEARN =
  /(^|[\s;&|()`$])(sudo|su|doas|rm|rmdir|shred|dd|mkfs[\w.]*|chmod|chown|chgrp|eval|kill|killall|pkill|reboot|shutdown|poweroff|systemctl|mount|umount)(\s|$)/;

const NEVER_PROGRAMS = new Set([
  "sudo",
  "su",
  "doas",
  "rm",
  "rmdir",
  "shred",
  "dd",
  "chmod",
  "chown",
  "chgrp",
  "eval",
  "kill",
  "killall",
  "pkill",
  "reboot",
  "shutdown",
  "poweroff",
  "systemctl",
  "mount",
  "umount",
]);

// They run whatever they are given, or send data out: a permission for the program alone would allow everything.
const ANYTHING = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "csh",
  "tcsh",
  "env",
  "exec",
  "nohup",
  "setsid",
  "timeout",
  "watch",
  "time",
  "command",
  "builtin",
  "busybox",
  "script",
  "ssh",
  "scp",
  "sftp",
  "nc",
  "ncat",
  "netcat",
  "telnet",
  "ftp",
  "curl",
  "wget",
  "rsync",
  "nmap",
  "socat",
]);

// Tools whose first word is a sub-command (`git status`, `bun test`, `cargo build`): the permission is the tool and the sub-command, so `git status` does not teach `git push`.
const SUBCOMMAND_TOOLS = new Set([
  "git",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "cargo",
  "go",
  "docker",
  "kubectl",
  "helm",
  "terraform",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "make",
  "just",
  "task",
  "deno",
  "dotnet",
  "gradle",
  "mvn",
  "composer",
  "bundle",
  "rake",
]);
// ...and for these the script or package comes next: `bun run typecheck`, `npm run lint`.
const RUN_WORDS = new Set(["run", "run-script", "exec", "x", "dlx"]);
// Run a package straight from the registry: `bunx biome check`: the package and its first word.
const RUNNERS = new Set(["npx", "bunx", "pnpx"]);
// Run a script file: `node scripts/x.js`: the program and the file.
const INTERPRETERS = new Set([
  "node",
  "python",
  "python3",
  "ruby",
  "perl",
  "php",
  "lua",
]);
// Flags that make an interpreter run text from the command line: they would allow any code.
const EVAL_FLAGS = new Set(["-e", "-c", "--eval", "-p", "--print", "-r"]);
const INFO_FLAGS = new Set(["--version", "-v", "-V", "--help", "-h"]);
// xargs flags that take the next word as their value.
const XARGS_VALUE_FLAGS = new Set([
  "-n",
  "-I",
  "-L",
  "-P",
  "-s",
  "-d",
  "-E",
  "-a",
]);

// Read-only helpers that may be taught by the program alone, besides the programs the built-in rules already know (passed in): `xargs wc`, `tree`.
const READ_ONLY_EXTRA = new Set([
  "tree",
  "du",
  "df",
  "which",
  "whoami",
  "date",
  "uname",
  "hostname",
  "id",
  "column",
  "fold",
  "paste",
  "comm",
  "join",
  "printenv",
  "lsof",
]);

const base = (word: string): string => word.split("/").pop() ?? word;

/**
 * The words a permission would hold for one command of a line, or null when this command is never taught as a permission (it deletes, escalates, runs anything, or sends data out).
 * `readOnly` is the set of programs the built-in rules already know to be read-only: those may be taught by the program alone; any other program is taught with ALL its words (`mv a b`),
 * so a permission for it cannot be wider than what the person saw.
 */
export function derivePrefix(
  words: readonly string[],
  readOnly: ReadonlySet<string>,
): string[] | null {
  const program = words[0];
  if (!program) return null;
  const name = base(program);
  if (NEVER_PROGRAMS.has(name) || name.startsWith("mkfs") || ANYTHING.has(name))
    return null;
  const rest = words.slice(1);

  if (name === "xargs") {
    let i = 0;
    while (i < rest.length && (rest[i] as string).startsWith("-"))
      i += XARGS_VALUE_FLAGS.has(rest[i] as string) ? 2 : 1;
    const inner = derivePrefix(rest.slice(i), readOnly);
    return inner ? ["xargs", ...inner] : null;
  }
  if (RUNNERS.has(name)) {
    let i = 0;
    while (i < rest.length && (rest[i] as string).startsWith("-")) i++;
    const pkg = rest[i];
    if (!pkg) return null;
    const next = rest[i + 1];
    return next && !next.startsWith("-")
      ? [program, pkg, next]
      : [program, pkg];
  }
  if (SUBCOMMAND_TOOLS.has(name)) {
    const sub = rest[0];
    if (!sub) return null;
    if (sub.startsWith("-")) return INFO_FLAGS.has(sub) ? [program, sub] : null;
    const next = rest[1];
    return RUN_WORDS.has(sub) && next && !next.startsWith("-")
      ? [program, sub, next]
      : [program, sub];
  }
  if (INTERPRETERS.has(name)) {
    const first = rest[0];
    if (!first) return null;
    if (first.startsWith("-"))
      return EVAL_FLAGS.has(first) || !INFO_FLAGS.has(first)
        ? null
        : [program, first];
    return [program, first];
  }
  if (readOnly.has(name) || READ_ONLY_EXTRA.has(name)) return [program];
  return [...words];
}

/** True when the command's words start with the permission's words, word for word. */
export const matchesPrefix = (
  prefix: readonly string[],
  words: readonly string[],
): boolean =>
  prefix.length > 0 &&
  words.length >= prefix.length &&
  prefix.every((w, i) => words[i] === w);

/** `["bun", "test"]` becomes `command(bun test)`. */
export const formatEntry = (prefix: readonly string[]): string =>
  `command(${prefix.join(" ")})`;

/** The words of a `command(...)` entry, or null when it is not written that way. */
export function parseEntry(entry: string): string[] | null {
  const hit = /^command\(([^()]*)\)$/.exec(entry.trim());
  if (!hit) return null;
  const words = (hit[1] as string).trim().split(/\s+/).filter(Boolean);
  return words.length > 0 ? words : null;
}

// A word of a permission is plain text: nothing the shell would treat as syntax.
const PLAIN_WORD = /^[^\s|&;<>$`\\(){}*?!#~"']+$/;
const hasControl = (w: string): boolean =>
  [...w].some((c) => c.charCodeAt(0) < 32);

export const MAX_ENTRY_WORDS = 12;
export const MAX_ENTRIES = 500;

/** Why this entry cannot be saved, or null when it can. For what the person types in the settings card; what "Always allow" derives is held to the same rules by `derivePrefix`. */
export function problemWith(entry: string): string | null {
  const words = parseEntry(entry);
  if (!words)
    return "write it as command(program words), for example command(bun test)";
  if (words.length > MAX_ENTRY_WORDS)
    return `it has more than ${MAX_ENTRY_WORDS} words`;
  const odd = words.find(
    (w) => !PLAIN_WORD.test(w) || hasControl(w) || w.length > 100,
  );
  if (odd !== undefined) return `\`${odd}\` is not a plain word`;
  const name = base(words[0] as string);
  if (NEVER_PROGRAMS.has(name) || name.startsWith("mkfs"))
    return `\`${name}\` deletes, changes permissions or ends processes: it always asks`;
  if (ANYTHING.has(name))
    return `\`${name}\` can run anything or send data out: it always asks`;
  if (name === "xargs") {
    let i = 1;
    while (i < words.length && (words[i] as string).startsWith("-"))
      i += XARGS_VALUE_FLAGS.has(words[i] as string) ? 2 : 1;
    if (i >= words.length)
      return "name what xargs runs, for example command(xargs wc)";
    return problemWith(formatEntry(words.slice(i)));
  }
  if (
    (INTERPRETERS.has(name) || name === "bun" || name === "deno") &&
    words.slice(1).some((w) => EVAL_FLAGS.has(w))
  )
    return `\`${name}\` with that flag runs any code: it always asks`;
  return null;
}
