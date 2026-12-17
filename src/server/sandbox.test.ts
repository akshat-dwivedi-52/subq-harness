import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bareEnv,
  bwrapBase,
  bwrapCommand,
  DENIED_FILE,
  detectSandbox,
  findBun,
  findExecutable,
  HIDDEN_IN_HOME,
  hiddenPaths,
  NOT_SHARED_AT_TOP,
  SANDBOX,
  sandboxEnv,
} from "./sandbox";

const ok = async () => ({ ok: true, message: "" });
const refuse = (message: string) => async () => ({ ok: false, message });

describe("finding programs", () => {
  test("finds a program on PATH and says nothing when there is none", () => {
    expect(findExecutable("sh")).toBeDefined();
    expect(findExecutable("definitely-not-a-program-xyz")).toBeUndefined();
    expect(
      findExecutable("sh", { PATH: "/nonexistent" }, ["/usr/bin"]),
    ).toBeDefined();
  });

  test("the Bun that runs scripts is the one running this server when it is Bun", () => {
    expect(process.versions.bun).toBeDefined(); // these tests run on Bun
    expect(findBun()).toBe(process.execPath);
  });
});

describe("what this computer can do", () => {
  test("anything but Linux has no sandbox, and says which system it is", async () => {
    for (const [platform, name] of [
      ["darwin", "macOS"],
      ["win32", "Windows"],
    ] as const) {
      const s = await detectSandbox({
        platform,
        bwrap: "/usr/bin/bwrap",
        probe: ok,
      });
      expect(s.sandboxed).toBe(false);
      if (!s.sandboxed) {
        expect(s.reason).toBe("not-linux");
        expect(s.detail).toContain(name);
        expect(s.detail).toContain("Linux");
      }
    }
  });

  test("Linux without bubblewrap has no sandbox and is told how to get one", async () => {
    const s = await detectSandbox({ platform: "linux", bwrap: null });
    expect(s.sandboxed).toBe(false);
    if (!s.sandboxed) {
      expect(s.reason).toBe("no-bwrap");
      expect(s.detail).toContain("bubblewrap");
    }
  });

  test("bubblewrap that cannot start (namespaces switched off) is no sandbox, with its own message", async () => {
    const s = await detectSandbox({
      platform: "linux",
      bwrap: "/usr/bin/bwrap",
      probe: refuse("bwrap: No permissions to create new namespace"),
    });
    expect(s.sandboxed).toBe(false);
    if (!s.sandboxed) {
      expect(s.reason).toBe("bwrap-failed");
      expect(s.detail).toContain("No permissions to create new namespace");
    }
  });

  test("a working bubblewrap is a sandbox, with the size limit on the scratch folder", async () => {
    const seen: string[][] = [];
    const s = await detectSandbox({
      platform: "linux",
      bwrap: "/usr/bin/bwrap",
      probe: async (_b, args) => {
        seen.push(args);
        return { ok: true, message: "" };
      },
    });
    expect(s).toEqual({
      sandboxed: true,
      bwrap: "/usr/bin/bwrap",
      scratchBytes: SANDBOX.scratchBytes,
      computer: true,
    });
    expect(seen).toHaveLength(2); // the system view, then the view of the computer
    expect(seen[0]).toContain("--size");
  });

  test("an older bubblewrap without --size still gives a sandbox, just without that limit", async () => {
    const s = await detectSandbox({
      platform: "linux",
      bwrap: "/usr/bin/bwrap",
      probe: async (_b, args) =>
        args.includes("--size")
          ? { ok: false, message: "bwrap: Unknown option --size" }
          : { ok: true, message: "" },
    });
    expect(s).toEqual({
      sandboxed: true,
      bwrap: "/usr/bin/bwrap",
      scratchBytes: 0,
      computer: true,
    });
  });
});

describe("the sandbox's command line", () => {
  test("every namespace is unshared, the environment is cleared, and it dies with its parent", () => {
    const args = bwrapBase(SANDBOX.scratchBytes);
    for (const flag of [
      "--unshare-all",
      "--clearenv",
      "--die-with-parent",
      "--new-session",
    ])
      expect(args).toContain(flag);
  });

  test("nothing is writable but the scratch folder: the only shares are read-only", () => {
    const args = bwrapCommand({
      bun: "/home/someone/.bun/bin/bun",
      workDir: "/tmp/subq-code-abc",
      scratchBytes: 0,
      program: ["/opt/bun/bun", "run", "x"],
    });
    // no read-write bind at all, and nothing of the person's home beyond the single `bun` file
    expect(args).not.toContain("--bind");
    expect(args).not.toContain("--bind-try");
    const shared = args.flatMap((a, i) =>
      a === "--ro-bind" || a === "--ro-bind-try" ? [args[i + 1]] : [],
    );
    expect(shared).toContain("/usr");
    expect(shared).toContain("/home/someone/.bun/bin/bun");
    expect(shared.filter((p) => p?.startsWith("/home"))).toEqual([
      "/home/someone/.bun/bin/bun",
    ]);
    expect(args).toContain("--tmpfs");
  });

  test("the program runs under an address-space limit, with its arguments passed untouched", () => {
    const args = bwrapCommand({
      bun: "/x/bun",
      workDir: "/tmp/w",
      scratchBytes: 0,
      program: ["/opt/bun/bun", "--no-install", "run", "a b", "$(rm -rf /)"],
    });
    const at = args.indexOf("/bin/sh");
    expect(args.slice(at, at + 2)).toEqual(["/bin/sh", "-c"]);
    expect(args[at + 2]).toContain(`ulimit -v ${SANDBOX.memoryKb}`);
    // the arguments follow as separate words, never inside the shell text
    expect(args.slice(-2)).toEqual(["a b", "$(rm -rf /)"]);
    expect(args[at + 2]).not.toContain("rm -rf");
  });

  test("the script's environment holds no secret of the server's", () => {
    const env = sandboxEnv({
      SUBQ_API_KEY: "secret",
      TINYFISH_API_KEY: "secret",
      HOME: "/home/someone",
      TZ: "Europe/Paris",
    });
    expect(Object.keys(env).sort()).toEqual(["HOME", "PATH", "TMPDIR", "TZ"]);
    expect(env.HOME).toBe("/tmp");
    expect(JSON.stringify(env)).not.toContain("secret");
    expect(Object.keys(bareEnv())).toEqual(["PATH"]);
  });
});

describe("can a program be given the computer's files here?", () => {
  const linux = { platform: "linux" as const, bwrap: "/usr/bin/bwrap" };

  test("it is probed for real, with the seccomp filter handed over", async () => {
    const seen: { args: string[]; filter?: Buffer }[] = [];
    const s = await detectSandbox({
      ...linux,
      probe: async (_b, args, filter) => {
        seen.push({ args, ...(filter ? { filter } : {}) });
        return { ok: true, message: "" };
      },
    });
    expect(s).toMatchObject({ sandboxed: true, computer: true });
    const computer = seen[1];
    expect(computer?.args).toContain("--seccomp");
    expect(computer?.filter?.length).toBeGreaterThan(0);
    // the first probe, the system view, has no filter
    expect(seen[0]?.filter).toBeUndefined();
  });

  test("a bubblewrap that starts the system view but not the computer view is a sandbox without file access, with the reason", async () => {
    const s = await detectSandbox({
      ...linux,
      probe: async (_b, args) =>
        args.includes("--seccomp")
          ? {
              ok: false,
              message: "bwrap: Can't bind mount /x: Permission denied",
            }
          : { ok: true, message: "" },
    });
    expect(s.sandboxed).toBe(true);
    if (s.sandboxed) {
      expect(s.computer).toBe(false);
      expect(s.computerDetail).toContain("Can't bind mount /x");
    }
  });

  test("on a CPU the filter is not written for there is no file access, and it says why", async () => {
    const s = await detectSandbox({
      ...linux,
      arch: "riscv64",
      probe: async () => ({ ok: true, message: "" }),
    });
    expect(s).toMatchObject({ sandboxed: true, computer: false });
    if (s.sandboxed) expect(s.computerDetail).toContain("riscv64");
  });
});

describe("the view of the computer", () => {
  const command = (hidden = { dirs: [] as string[], files: [] as string[] }) =>
    bwrapCommand({
      bun: "/home/someone/.bun/bin/bun",
      workDir: "/tmp/subq-code-abc",
      scratchBytes: 0,
      view: "computer",
      home: "/home/someone",
      cwd: "/home/someone/project",
      hidden,
      program: ["/.subq/bun", "run", "x"],
    });
  const sharedAt = (args: string[]): string[] =>
    args.flatMap((a, i) => (a === "--ro-bind" ? [args[i + 2] as string] : []));

  test("every top-level folder of this computer is shared read-only, and nothing is shared read-write", () => {
    const args = command();
    expect(args).not.toContain("--bind");
    expect(args).not.toContain("--bind-try");
    expect(args).not.toContain("--dev-bind");
    const top = fs
      .readdirSync("/")
      .filter((n) => !(NOT_SHARED_AT_TOP as readonly string[]).includes(n))
      .filter((n) => fs.lstatSync(`/${n}`).isDirectory());
    for (const name of top) expect(sharedAt(args)).toContain(`/${name}`);
  });

  test("the folders that hold sockets, devices and system state are NOT shared: /run, /tmp, /sys, /root, /boot", () => {
    const shared = sharedAt(command());
    for (const name of NOT_SHARED_AT_TOP)
      expect(shared).not.toContain(`/${name}`);
    expect(shared).not.toContain("/");
    // a link is copied as a link, never followed into a folder that is left out
    const links = command().flatMap((a, i, all) =>
      a === "--symlink" ? [all[i + 2]] : [],
    );
    for (const name of NOT_SHARED_AT_TOP)
      expect(links).not.toContain(`/${name}`);
  });

  test("the program starts in the folder it was given, with the real home folder as HOME, and under the seccomp filter", () => {
    const args = command();
    expect(
      args.slice(args.indexOf("--chdir"), args.indexOf("--chdir") + 2),
    ).toEqual(["--chdir", "/home/someone/project"]);
    expect(
      args.slice(args.indexOf("HOME") - 1, args.indexOf("HOME") + 2),
    ).toEqual(["--setenv", "HOME", "/home/someone"]);
    expect(
      args.slice(args.indexOf("--seccomp"), args.indexOf("--seccomp") + 2),
    ).toEqual(["--seccomp", "3"]);
  });

  test("hidden places are covered AFTER the folders they are in, and answer 'permission denied'", () => {
    const args = command({
      dirs: ["/home/someone/.ssh"],
      files: ["/home/someone/project/.env"],
    });
    const shareHome = args.findIndex(
      (a, i) => a === "--ro-bind" && args[i + 2] === "/home",
    );
    const coverDir = args.indexOf("/home/someone/.ssh");
    const coverFile = args.indexOf("/home/someone/project/.env");
    expect(shareHome).toBeGreaterThan(-1);
    expect(coverDir).toBeGreaterThan(shareHome);
    expect(coverFile).toBeGreaterThan(shareHome);
    // a folder with no permissions, and a file with none (made by the caller, in its own folder)
    expect(args.slice(coverDir - 3, coverDir)).toEqual([
      "--perms",
      "0000",
      "--tmpfs",
    ]);
    expect(args.slice(coverFile - 2, coverFile + 1)).toEqual([
      "--ro-bind",
      `/tmp/subq-code-abc/${DENIED_FILE}`,
      "/home/someone/project/.env",
    ]);
  });

  test("the sandbox's own mount points live in /.subq, a place no computer has: nothing there can collide with a shared folder", () => {
    expect(SANDBOX.bunPath.startsWith("/.subq/")).toBe(true);
    expect(SANDBOX.workDir.startsWith("/.subq/")).toBe(true);
  });

  test("the system view is unchanged: /usr and its links, nothing of the person's, no filter", () => {
    const args = bwrapCommand({
      bun: "/x/bun",
      workDir: "/tmp/w",
      scratchBytes: 0,
      program: ["/.subq/bun"],
    });
    expect(args).not.toContain("--seccomp");
    expect(sharedAt(args)).toEqual(
      expect.arrayContaining(["/usr", SANDBOX.bunPath, SANDBOX.workDir]),
    );
    expect(sharedAt(args)).not.toContain("/home");
    expect(
      args.slice(args.indexOf("--chdir"), args.indexOf("--chdir") + 2),
    ).toEqual(["--chdir", "/tmp"]);
  });
});

describe("what the view of the computer hides", () => {
  const scratch = (): string =>
    fs.mkdtempSync(path.join(os.tmpdir(), "subq-hidden-"));
  const touch = (...parts: string[]): string => {
    const file = path.join(...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
    return file;
  };

  test("the secret places of a home folder that exist are hidden, and the ones that do not are not mentioned (a mount point must exist)", () => {
    const home = scratch();
    touch(home, ".ssh", "id_rsa");
    touch(home, ".config", "gcloud", "credentials.db");
    touch(home, ".netrc");
    touch(home, "Documents", "note.txt");
    const hidden = hiddenPaths({
      home,
      roots: [],
      dataDir: path.join(home, "nope"),
    });
    expect(
      hidden.dirs.map((d) => path.relative(fs.realpathSync(home), d)).sort(),
    ).toEqual([".config/gcloud", ".ssh"]);
    expect(hidden.files.map((f) => path.basename(f))).toEqual([".netrc"]);
    // an ordinary document is not hidden
    expect(
      [...hidden.dirs, ...hidden.files].some((p) => p.includes("Documents")),
    ).toBe(false);
    fs.rmSync(home, { recursive: true, force: true });
  });

  test("the .env files of the server's folder and of the project are hidden, and the app's data folder with them", () => {
    const home = scratch();
    const project = scratch();
    const data = scratch();
    touch(project, ".env");
    touch(project, ".env.local");
    touch(project, ".envrc.bak"); // not an .env file
    touch(project, "src", ".env"); // only the top of the folder is looked at
    const hidden = hiddenPaths({ home, roots: [project], dataDir: data });
    const real = fs.realpathSync(project);
    expect(hidden.files).toEqual(
      [path.join(real, ".env"), path.join(real, ".env.local")].sort(),
    );
    expect(hidden.dirs).toEqual([fs.realpathSync(data)]);
    for (const d of [home, project, data])
      fs.rmSync(d, { recursive: true, force: true });
  });

  test("a folder inside a hidden folder is not listed again, and a link is hidden where it points", () => {
    const home = scratch();
    touch(home, ".config", "gcloud", "x");
    touch(home, ".config", "git", "credentials");
    const elsewhere = scratch();
    touch(elsewhere, "keys", "k");
    fs.symlinkSync(path.join(elsewhere, "keys"), path.join(home, ".ssh"));
    const hidden = hiddenPaths({
      home,
      roots: [],
      dataDir: path.join(home, "none"),
      extra: [path.join(home, ".config", "gcloud", "x")],
    });
    expect(hidden.dirs).toContain(
      fs.realpathSync(path.join(elsewhere, "keys")),
    );
    // the extra file lies inside the hidden gcloud folder: nothing more to do for it
    expect(hidden.files).toEqual([]);
    for (const d of [home, elsewhere])
      fs.rmSync(d, { recursive: true, force: true });
  });

  test("the list covers the places that matter most, and is easy to add to", () => {
    for (const d of [".ssh", ".gnupg", ".aws", ".claude", ".mozilla"])
      expect(HIDDEN_IN_HOME.dirs as readonly string[]).toContain(d);
    for (const f of [".netrc", ".npmrc", ".git-credentials", ".bash_history"])
      expect(HIDDEN_IN_HOME.files as readonly string[]).toContain(f);
  });

  test("the program's HOME is the real home folder in the computer view, and /tmp in the system view", () => {
    expect(sandboxEnv({}, "/home/someone").HOME).toBe("/home/someone");
    expect(sandboxEnv({}).HOME).toBe("/tmp");
    expect(
      Object.keys(sandboxEnv({ SUBQ_API_KEY: "secret" }, "/h")).sort(),
    ).toEqual(["HOME", "PATH", "TMPDIR"]);
    expect(bwrapBase(0, "computer", "/h")).toContain("/h");
  });
});
