import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAllowlist } from "./allowlist";
import type { ApprovalRequest, Gate } from "./approvals";
import { Capture, commandEnv, createShellTool, SHELL_LIMITS } from "./shell";

class Stopped extends Error {}
const asked: ApprovalRequest[] = [];
let allow = true;
// what the person answers with: "always" also does what the real gate does for it (it teaches the allow-list)
let answer: "yes" | "always" | "no" = "yes";
const gate: Gate = {
  mode: "manual",
  check: async (req) => {
    asked.push(req);
    if (!allow || answer === "no") return false;
    if (answer === "always" && req.kind === "command") req.remember?.save();
    return true;
  },
};
let dir: string;
const ctxWith = (signal: AbortSignal = new AbortController().signal) =>
  ({
    signal,
    toolCallId: "call-3",
    agentName: "subq",
    stop: (reason: string) => {
      throw new Stopped(reason);
    },
  }) as never;
let home: string;
const rules = () => createAllowlist(home).forProject("p-1");
const bash = (withRules = false) =>
  createShellTool(dir, gate, "demo", withRules ? rules() : undefined).bash;
const run = async (command: string, timeoutMs?: number, signal?: AbortSignal) =>
  String(
    await bash()?.execute({ command, timeoutMs } as never, ctxWith(signal)),
  );
const runWithRules = async (command: string) =>
  String(await bash(true)?.execute({ command } as never, ctxWith()));

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-shell-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-shell-home-"));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  asked.length = 0;
  allow = true;
  answer = "yes";
  fs.rmSync(path.join(home, "harness"), { recursive: true, force: true });
});

describe("a command that is not on the allow-list is shown first, then run in the project folder", () => {
  test("it asks with the command itself and why, then returns the exit code and what it printed", async () => {
    const out = await run("sh -c 'echo hello'");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      tool: "bash",
      kind: "command",
      title: "Run command",
      detail: "sh -c 'echo hello'",
      callId: "call-3",
      by: "subq",
    });
    expect(asked[0]?.note).toMatch(/not on the list/);
    // no store of rules in this tool: nothing to teach, so no "always" for it
    expect(asked[0]?.remember).toBeUndefined();
    expect(out).toBe("Exit code 0.\nstdout:\nhello");
  });

  test("the working directory is the project folder", async () => {
    expect(await run("pwd")).toContain(fs.realpathSync(dir));
  });

  test("a failing command is reported, not thrown: its exit code and its stderr", async () => {
    const out = await run("echo oops >&2; exit 3");
    expect(asked).toHaveLength(1);
    expect(out).toContain("Exit code 3.");
    expect(out).toContain("stderr:\noops");
    expect(await run("true")).toBe("Exit code 0.\n(no output)");
    expect(asked).toHaveLength(1); // `true` is on the list
  });

  test("a no runs nothing and ends the run with the reason", async () => {
    allow = false;
    let message = "";
    try {
      await run("touch ran.txt");
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/declined to run this command/);
    expect(fs.existsSync(path.join(dir, "ran.txt"))).toBe(false);
  });

  test("nothing is waiting on the keyboard: a command that reads input sees the end of it at once", async () => {
    expect(await run("cat")).toBe("Exit code 0.\n(no output)");
  });
});

describe("commands on the allow-list run without asking", () => {
  test("plain reads inside the project run at once, and nobody is asked", async () => {
    fs.writeFileSync(path.join(dir, "notes.txt"), "alpha\nbeta\n");
    expect(await run("cat notes.txt")).toBe(
      "Exit code 0.\nstdout:\nalpha\nbeta",
    );
    expect(await run("grep -n beta notes.txt")).toContain("2:beta");
    expect(await run("ls")).toContain("notes.txt");
    expect(await run("pwd")).toContain(fs.realpathSync(dir));
    expect(await run("echo hi")).toContain("hi");
    expect(asked).toHaveLength(0);
  });

  test("a read that reaches outside the project asks", async () => {
    await run("cat /etc/hostname");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.note).toMatch(/outside the project/);
  });

  test("a no for a command that asks runs nothing", async () => {
    answer = "no";
    await expect(run("touch nope.txt")).rejects.toThrow(/declined/);
    expect(fs.existsSync(path.join(dir, "nope.txt"))).toBe(false);
  });

  test("the description tells the model what runs on its own and that the rest is asked", () => {
    const description = bash()?.description ?? "";
    expect(description).toMatch(/run at once/);
    expect(description).toMatch(/allow it for good/);
    expect(description).toContain(dir);
  });
});

describe("teaching the allow-list: always allow this command", () => {
  test("a command that asks offers to be remembered, and after 'always' the same command runs without asking", async () => {
    answer = "always";
    expect(await runWithRules("sh -c 'echo first'")).toContain("first");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.remember).toEqual({
      label: "sh -c 'echo first'",
      save: expect.any(Function),
    });
    expect(rules().list()).toEqual(["sh -c 'echo first'"]);
    // next time: no question at all, whatever the person would answer
    answer = "no";
    expect(await runWithRules("sh -c 'echo first'")).toContain("first");
    expect(asked).toHaveLength(1);
  });

  test("only that exact command is taught: a different one still asks", async () => {
    answer = "always";
    await runWithRules("sh -c 'echo one'");
    answer = "yes";
    await runWithRules("sh -c 'echo two'");
    await runWithRules("sh -c 'echo one' && echo more");
    expect(asked).toHaveLength(3);
    expect(rules().list()).toEqual(["sh -c 'echo one'"]);
  });

  test("allowing once teaches nothing", async () => {
    answer = "yes";
    await runWithRules("sh -c 'echo once'");
    await runWithRules("sh -c 'echo once'");
    expect(asked).toHaveLength(2);
    expect(rules().list()).toEqual([]);
  });

  test("a no teaches nothing and runs nothing", async () => {
    answer = "no";
    await expect(runWithRules("sh -c 'touch no.txt'")).rejects.toThrow(
      /declined/,
    );
    expect(rules().list()).toEqual([]);
    expect(fs.existsSync(path.join(dir, "no.txt"))).toBe(false);
  });

  test("commands that delete or escalate are asked every time and cannot be taught", async () => {
    answer = "always";
    fs.writeFileSync(path.join(dir, "junk.txt"), "x");
    await runWithRules("rm junk.txt");
    expect(asked[0]?.remember).toBeUndefined();
    expect(rules().list()).toEqual([]);
    fs.writeFileSync(path.join(dir, "junk.txt"), "x");
    await runWithRules("rm junk.txt");
    expect(asked).toHaveLength(2);
  });

  test("what was taught belongs to its project", async () => {
    answer = "always";
    await runWithRules("sh -c 'echo mine'");
    const other = createAllowlist(home).forProject("p-2");
    expect(other.has("sh -c 'echo mine'")).toBe(false);
  });
});

describe("limits", () => {
  test("a command that runs too long is killed, with its children, and the time limit is said", async () => {
    const started = Date.now();
    const out = await run("sleep 30 & echo started; wait", 300);
    expect(out).toContain("Killed after 300 ms");
    expect(out).toContain("started");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("when the run is stopped the command is killed and the call ends as cancelled", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const started = Date.now();
    let message = "";
    try {
      await run("sleep 30", undefined, controller.signal);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/cancelled/);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("a long output keeps its start and its end and says how much was cut", async () => {
    const out = await run(
      "head -c 100000 /dev/zero | tr '\\0' 'x'; echo; echo THE-END",
    );
    expect(out).toMatch(/\[\d+ chars cut\]/);
    expect(out).toContain("THE-END");
    expect(out.length).toBeLessThan(SHELL_LIMITS.outputChars + 400);
  });
});

describe("secrets stay out of a command's environment", () => {
  test("names that hold a secret, and URLs with a password, are not passed on; everything else is", async () => {
    process.env.SUBQ_API_KEY = "secret-1";
    process.env.MY_SERVICE_TOKEN = "secret-2";
    process.env.DATABASE_URL = "postgres://user:pass@host/db";
    process.env.HARMLESS_SETTING = "fine";
    try {
      const out = await run(
        'echo "[$SUBQ_API_KEY][$MY_SERVICE_TOKEN][$DATABASE_URL][$HARMLESS_SETTING]"',
      );
      expect(out).toContain("[][][][fine]");
      expect(await run("env")).not.toMatch(/secret-1|secret-2|user:pass/);
    } finally {
      delete process.env.SUBQ_API_KEY;
      delete process.env.MY_SERVICE_TOKEN;
      delete process.env.DATABASE_URL;
      delete process.env.HARMLESS_SETTING;
    }
  });

  test("commandEnv matches whole words only: MONKEY and KEYBOARD stay, API_KEY and GITHUB_TOKEN go", () => {
    const env = commandEnv({
      MONKEY: "1",
      KEYBOARD: "2",
      PATH: "/bin",
      TINYFISH_API_KEY: "x",
      GITHUB_TOKEN: "y",
      AWS_SECRET_ACCESS_KEY: "z",
      UNSET: undefined,
    });
    expect(Object.keys(env).sort()).toEqual(["KEYBOARD", "MONKEY", "PATH"]);
  });
});

describe("Capture", () => {
  test("short output is kept whole, long output keeps both ends", () => {
    const small = new Capture(20);
    small.push("abc");
    small.push("def");
    expect(small.text()).toBe("abcdef");
    const big = new Capture(10);
    big.push("0123456789");
    big.push("ABCDEFGHIJ");
    big.push("xyz");
    // 23 characters in, a head of 5 and a tail of 5 kept: 13 are cut
    expect(big.text()).toBe("01234\n… [13 chars cut] …\nIJxyz");
  });
});
