// Where code the model wrote may run (code mode, code-mode.ts). On Linux with bubblewrap (`bwrap`) it runs inside a sandbox: no network, no home folder, no environment variables,
// nothing but a read-only system and an empty scratch folder, and the whole sandbox dies when its parent does. Anywhere else (macOS, Windows, a Linux without bubblewrap or one that
// forbids user namespaces) there is NO sandbox: `sandboxStatus()` says so and why, and the tool asks the person before running anything (see `createCodeTool`).
//
// Measured on the dev machine (Arch, bubblewrap 0.13.1, Bun 1.4.5): the script saw only HOME, PATH, PWD and TMPDIR; /home, /etc/passwd and the network were not there ("ENETUNREACH");
// /usr was read-only; one `kill(-pid)` on the group ended a busy loop and the program it had started; `ulimit -v` of 2 GB made an oversized allocation fail with "Out of memory".
//
// Two VIEWS of the computer (a session has one, fixed when it starts):
//   "system":   only /usr and its links, read-only. No file of the person's. This is the view of a program that may use the web tools.
//   "computer": every top-level folder of the computer, read-only, with the places that keep secrets hidden (HIDDEN_IN_HOME and friends), the Unix sockets closed off by a seccomp filter
//               (seccomp.ts: a read-only mount does NOT stop a program from connecting to a socket, measured), and `/run`, `/tmp`, `/sys` and the like left out. Still no network.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seccompFilter } from "./seccomp";

/** What the sandbox gives a script, and the Bun it runs with sits at a fixed place inside it. */
export const SANDBOX = {
  /** Address space a script may use, in KiB (`ulimit -v`): enough for Bun, small enough that a runaway allocation fails instead of taking the server's memory. */
  memoryKb: 4 * 1024 * 1024,
  /** The scratch folder (`/tmp` inside) is memory; this is the most it may hold. Left out when the installed bubblewrap is too old to have `--size`. */
  scratchBytes: 256 * 1024 * 1024,
  // Under a folder of their own at the root, never under /opt or /work: the "computer" view shares the computer's top-level folders read-only, and a mount point cannot be made inside one.
  bunPath: "/.subq/bun",
  workDir: "/.subq/work",
} as const;

export type SandboxView = "system" | "computer";

/** In the program's folder, made by the caller with mode 000: what a hidden file is replaced by. */
export const DENIED_FILE = "denied";

export type SandboxStatus =
  | {
      sandboxed: true;
      bwrap: string;
      scratchBytes: number;
      /** Whether the "computer" view works here (the filter exists for this CPU and the mounts and the filter start). */
      computer: boolean;
      /** Why not, when it does not. */
      computerDetail?: string;
    }
  | {
      sandboxed: false;
      reason: "not-linux" | "no-bwrap" | "bwrap-failed";
      /** What the person is told, in a sentence. */
      detail: string;
    };

const PLATFORM_NAMES: Record<string, string> = {
  darwin: "macOS",
  win32: "Windows",
  freebsd: "FreeBSD",
};

/** Looks `name` up on PATH (and in `extra` folders), without running anything. */
export function findExecutable(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  extra: readonly string[] = [],
): string | undefined {
  const folders = [...(env.PATH ?? "").split(path.delimiter), ...extra].filter(
    Boolean,
  );
  const names =
    process.platform === "win32"
      ? [`${name}.exe`, `${name}.cmd`, name]
      : [name];
  for (const folder of folders)
    for (const file of names) {
      const candidate = path.join(folder, file);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // not here
      }
    }
  return undefined;
}

/** The Bun that runs a script: the one running this server when it is Bun, else the first on PATH, else the usual install folder. Undefined when there is none (code mode is then not offered). */
export function findBun(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (process.versions.bun && process.execPath) return process.execPath;
  return findExecutable("bun", env, [
    path.join(env.BUN_INSTALL ?? path.join(os.homedir(), ".bun"), "bin"),
  ]);
}

// The `/bin`, `/lib`… of the host: a link (merged /usr, the usual case today) is copied as a link, a real folder is shared read-only.
function systemFolders(): string[] {
  const args: string[] = [];
  for (const dir of ["/bin", "/sbin", "/lib", "/lib32", "/lib64"]) {
    let info: fs.Stats;
    try {
      info = fs.lstatSync(dir);
    } catch {
      continue;
    }
    if (info.isSymbolicLink())
      args.push("--symlink", fs.readlinkSync(dir), dir);
    else if (info.isDirectory()) args.push("--ro-bind", dir, dir);
  }
  return args;
}

/** Top-level folders that are NOT shared in the "computer" view: they are rebuilt (`/proc`, `/dev`, `/tmp`) or hold sockets, devices and system state, never files a person asks about. */
export const NOT_SHARED_AT_TOP = [
  "proc",
  "dev",
  "sys",
  "tmp",
  "run",
  "boot",
  "root",
  "lost+found",
  "efi",
] as const;

// Every top-level folder of the computer, read-only (a link as a link), except those above. They are bound one by one over the sandbox's own empty root, not as `/`, so there is still room for
// the sandbox's own mount points (`/.subq`, `/tmp`).
function computerFolders(): string[] {
  const args: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync("/");
  } catch {
    return args;
  }
  for (const name of names.sort()) {
    if ((NOT_SHARED_AT_TOP as readonly string[]).includes(name)) continue;
    const dir = `/${name}`;
    let info: fs.Stats;
    try {
      info = fs.lstatSync(dir);
    } catch {
      continue;
    }
    if (info.isSymbolicLink())
      args.push("--symlink", fs.readlinkSync(dir), dir);
    else if (info.isDirectory()) args.push("--ro-bind", dir, dir);
  }
  return args;
}

/**
 * Places in a person's home folder that keep secrets (keys, tokens, cookies, saved passwords, histories, the agents' own credentials). In the "computer" view they are replaced by an empty
 * folder or an empty file. A list like this is never complete: a secret kept anywhere else is readable, and that is the price of letting a program read the computer. Extend it freely.
 */
export const HIDDEN_IN_HOME = {
  dirs: [
    ".ssh",
    ".gnupg",
    ".pki",
    ".aws",
    ".azure",
    ".kube",
    ".docker",
    ".terraform.d",
    ".password-store",
    ".local/share/keyrings",
    ".config/gcloud",
    ".config/gh",
    ".config/git",
    ".config/rclone",
    ".config/op",
    ".config/1Password",
    ".config/Bitwarden",
    ".config/Signal",
    ".config/discord",
    ".config/Slack",
    ".config/Code",
    ".config/Cursor",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/microsoft-edge",
    ".mozilla",
    ".thunderbird",
    ".claude",
    ".codex",
    ".cursor",
    ".opencode",
    ".config/opencode",
    ".local/share/opencode",
  ],
  files: [
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    ".pgpass",
    ".my.cnf",
    ".s3cfg",
    ".boto",
    ".dockercfg",
    ".vault-token",
    ".Xauthority",
    ".claude.json",
    ".bash_history",
    ".zsh_history",
    ".python_history",
    ".psql_history",
    ".mysql_history",
    ".node_repl_history",
  ],
} as const;

export interface HiddenPaths {
  /** Replaced by an empty folder. */
  dirs: string[];
  /** Replaced by an empty file. */
  files: string[];
}

/**
 * What the "computer" view hides, as paths that exist right now (a mount point must exist): the secret places of `home`, and of the app itself: the `.env` files of the folders in `roots`
 * (the server's own folder and the project's: they hold this app's API keys), the app's data folder (every chat), and `extra` folders (the GPQA questions, which their authors ask us not to show).
 */
export function hiddenPaths(o: {
  home: string;
  roots: readonly string[];
  dataDir: string;
  extra?: readonly string[];
}): HiddenPaths {
  const dirs = new Set<string>();
  const files = new Set<string>();
  const kind = (p: string): "dir" | "file" | undefined => {
    try {
      const real = fs.statSync(p);
      return real.isDirectory() ? "dir" : real.isFile() ? "file" : undefined;
    } catch {
      return undefined;
    }
  };
  const add = (p: string, want?: "dir" | "file"): void => {
    const k = kind(p);
    if (!k || (want && k !== want)) return;
    // a link is hidden where it points: the empty folder or file goes over the real thing
    let target = p;
    try {
      target = fs.realpathSync(p);
    } catch {
      // keep the path as it is
    }
    (k === "dir" ? dirs : files).add(target);
  };
  for (const d of HIDDEN_IN_HOME.dirs) add(path.join(o.home, d), "dir");
  for (const f of HIDDEN_IN_HOME.files) add(path.join(o.home, f), "file");
  for (const root of o.roots) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      // not a folder we can list
    }
    for (const name of names)
      if (name === ".env" || name.startsWith(".env."))
        add(path.join(root, name), "file");
  }
  add(o.dataDir, "dir");
  for (const e of o.extra ?? []) add(e);
  // a folder inside another hidden folder is already hidden by it
  const all = [...dirs];
  const inner = (p: string): boolean =>
    all.some((d) => d !== p && p.startsWith(`${d}${path.sep}`));
  return {
    dirs: [...dirs].filter((d) => !inner(d)).sort(),
    files: [...files].filter((f) => !inner(f)).sort(),
  };
}

/** The environment a sandboxed script starts with: nothing of the server's (no keys), only what a program needs to run. `home` is the person's real home folder in the "computer" view (read-only there), `/tmp` otherwise. */
export function sandboxEnv(
  host: Readonly<Record<string, string | undefined>> = process.env,
  home = "/tmp",
): Record<string, string> {
  return {
    PATH: "/usr/bin:/bin",
    HOME: home,
    TMPDIR: "/tmp",
    ...(host.TZ ? { TZ: host.TZ } : {}),
  };
}

/** The environment of the `bwrap` program itself (the script's own comes from `sandboxEnv`): it only needs to be found and to run. */
export const bareEnv = (): NodeJS.ProcessEnv =>
  ({ PATH: "/usr/bin:/bin" }) as Record<string, string> as NodeJS.ProcessEnv;

/** The sandbox's arguments up to (not including) the program: every namespace unshared, a clean environment, the system (or the computer) read-only, an empty scratch folder. */
export function bwrapBase(
  scratchBytes: number,
  view: SandboxView = "system",
  home?: string,
): string[] {
  return [
    // dies with the server; its own session, so a terminal's signals never reach it
    "--die-with-parent",
    "--new-session",
    // network, processes, users, IPC, hostname: all of the script's own
    "--unshare-all",
    "--clearenv",
    ...Object.entries(sandboxEnv(process.env, home)).flatMap(([k, v]) => [
      "--setenv",
      k,
      v,
    ]),
    ...(view === "computer"
      ? computerFolders()
      : [
          "--ro-bind",
          "/usr",
          "/usr",
          ...systemFolders(),
          "--ro-bind-try",
          "/etc/ld.so.cache",
          "/etc/ld.so.cache",
        ]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    ...(scratchBytes > 0 ? ["--size", String(scratchBytes)] : []),
    "--tmpfs",
    "/tmp",
  ];
}

/**
 * The full command line of a sandboxed program: `bun` and the folder holding the program are shared read-only, and it runs under an address-space limit. In the "computer" view the hidden
 * places are covered, it starts in `cwd` (the project, or the home folder), and the seccomp filter is read from file descriptor 3 (the caller passes it as stdio[3]).
 */
export function bwrapCommand(o: {
  bun: string;
  workDir: string;
  scratchBytes: number;
  program: readonly string[];
  view?: SandboxView;
  /** "computer" view only. */
  hidden?: HiddenPaths;
  home?: string;
  cwd?: string;
}): string[] {
  const computer = o.view === "computer";
  return [
    ...bwrapBase(o.scratchBytes, o.view, computer ? o.home : undefined),
    // over the shared folders, so after them. A hidden place is not made to look empty: it answers "permission denied" (a folder with no permissions, a file with none), which tells the model
    // to stop looking, where an empty file could be read as "there is nothing secret here". (A bound /dev/null would do the same by accident: bubblewrap mounts binds `nodev`.)
    ...(computer
      ? [
          ...(o.hidden?.dirs ?? []).flatMap((d) => [
            "--perms",
            "0000",
            "--tmpfs",
            d,
          ]),
          ...(o.hidden?.files ?? []).flatMap((f) => [
            "--ro-bind",
            path.join(o.workDir, DENIED_FILE),
            f,
          ]),
        ]
      : []),
    "--ro-bind",
    o.bun,
    SANDBOX.bunPath,
    "--ro-bind",
    o.workDir,
    SANDBOX.workDir,
    "--chdir",
    computer ? (o.cwd ?? o.home ?? "/tmp") : "/tmp",
    ...(computer ? ["--seccomp", "3"] : []),
    // `ulimit` first (a failure of it is not worth stopping for), then the program, with its arguments passed as they are
    "/bin/sh",
    "-c",
    `ulimit -v ${SANDBOX.memoryKb} 2>/dev/null; exec "$@"`,
    "sh",
    ...o.program,
  ];
}

export interface Probe {
  ok: boolean;
  message: string;
}

// Starts the sandbox with a program that does nothing: proves bubblewrap is installed AND that this machine lets it create its namespaces (some distributions switch that off).
// With a `filter`, it is handed over as file descriptor 3, which `--seccomp 3` reads.
function runProbe(
  bwrap: string,
  args: string[],
  filter?: Buffer,
): Promise<Probe> {
  return new Promise((resolve) => {
    let stderr = "";
    let folder: string | undefined;
    let fd: number | undefined;
    const cleanup = (): void => {
      if (fd !== undefined) fs.closeSync(fd);
      if (folder) fs.rmSync(folder, { recursive: true, force: true });
    };
    if (filter) {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), "subq-probe-"));
      const file = path.join(folder, "filter.bpf");
      fs.writeFileSync(file, filter);
      fd = fs.openSync(file, "r");
    }
    const child = spawn(bwrap, args, {
      env: bareEnv(),
      stdio: ["ignore", "ignore", "pipe", ...(fd !== undefined ? [fd] : [])],
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.stderr?.setEncoding("utf8").on("data", (c: string) => {
      if (stderr.length < 2000) stderr += c;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      cleanup();
      resolve({ ok: false, message: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      cleanup();
      resolve({
        ok: code === 0,
        message: stderr.trim().split("\n")[0] ?? `exit code ${code}`,
      });
    });
  });
}

export interface DetectOptions {
  platform?: NodeJS.Platform;
  /** The bubblewrap program (`null`: there is none); looked up on PATH when left out. */
  bwrap?: string | null;
  probe?: (bwrap: string, args: string[], filter?: Buffer) => Promise<Probe>;
  /** The CPU the seccomp filter is looked up for (tests). */
  arch?: string;
  home?: string;
}

// Can a program be given a read-only view of the computer's files here? It needs the seccomp filter for this CPU, and bubblewrap has to be able to start with those mounts and that filter.
async function probeComputerView(
  probe: NonNullable<DetectOptions["probe"]>,
  bwrap: string,
  scratchBytes: number,
  arch?: string,
  home = os.homedir(),
): Promise<{ computer: boolean; computerDetail?: string }> {
  const filter = seccompFilter(arch);
  if (!filter)
    return {
      computer: false,
      computerDetail: `No seccomp filter is written for this CPU (${arch ?? process.arch}), so a program cannot safely be given this computer's files.`,
    };
  const result = await probe(
    bwrap,
    [
      ...bwrapBase(scratchBytes, "computer", home),
      "--seccomp",
      "3",
      "/bin/true",
    ],
    filter,
  );
  return result.ok
    ? { computer: true }
    : {
        computer: false,
        computerDetail: `The read-only view of this computer could not start here${result.message ? ` (${result.message})` : ""}.`,
      };
}

/** Works out what this computer can do. Not cached: `sandboxStatus` is the one to call. */
export async function detectSandbox(
  options: DetectOptions = {},
): Promise<SandboxStatus> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux")
    return {
      sandboxed: false,
      reason: "not-linux",
      detail: `This computer runs ${PLATFORM_NAMES[platform] ?? platform}, and the sandbox (bubblewrap) only exists on Linux.`,
    };
  const bwrap =
    options.bwrap === null
      ? undefined
      : (options.bwrap ?? findExecutable("bwrap"));
  if (!bwrap)
    return {
      sandboxed: false,
      reason: "no-bwrap",
      detail:
        "Bubblewrap (the `bwrap` program) is not installed, so there is no sandbox. Installing it (for example `sudo apt install bubblewrap`) turns the sandbox on.",
    };
  const probe = options.probe ?? runProbe;
  let message = "";
  // with a size limit on the scratch folder first; an older bubblewrap that does not know `--size` gets the sandbox without it
  for (const scratchBytes of [SANDBOX.scratchBytes, 0]) {
    const result = await probe(bwrap, [
      ...bwrapBase(scratchBytes),
      "/bin/true",
    ]);
    if (result.ok) {
      const view = await probeComputerView(
        probe,
        bwrap,
        scratchBytes,
        options.arch,
        options.home,
      );
      return { sandboxed: true, bwrap, scratchBytes, ...view };
    }
    message ||= result.message;
  }
  return {
    sandboxed: false,
    reason: "bwrap-failed",
    detail: `Bubblewrap is installed but could not start a sandbox here${message ? ` (${message})` : ""}. Some systems switch off the unprivileged namespaces it needs.`,
  };
}

// A good answer is kept for good, a bad one for half a minute (installing bubblewrap should not need a restart, and a missing one should not be probed on every call).
let cached:
  | { at: number; keep: boolean; status: Promise<SandboxStatus> }
  | undefined;
const RECHECK_MS = 30_000;

export function sandboxStatus(): Promise<SandboxStatus> {
  if (cached && (cached.keep || Date.now() - cached.at < RECHECK_MS))
    return cached.status;
  const entry = {
    at: Date.now(),
    keep: false,
    status: detectSandbox(),
  };
  cached = entry;
  entry.status
    .then((s) => {
      entry.keep = s.sandboxed;
    })
    .catch(() => undefined);
  return entry.status;
}

/** Forgets what was found (tests). */
export function resetSandboxStatus(): void {
  cached = undefined;
}
