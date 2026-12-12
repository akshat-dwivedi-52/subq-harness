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
import type { ApprovalRequest, Gate } from "./approvals";
import { Capture, commandEnv, createShellTool, SHELL_LIMITS } from "./shell";

class Stopped extends Error {}
const asked: ApprovalRequest[] = [];
let allow = true;
const gate: Gate = {
  mode: "manual",
  check: async (req) => {
    asked.push(req);
    return allow;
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
const bash = () => createShellTool(dir, gate, "demo").bash;
const run = async (command: string, timeoutMs?: number, signal?: AbortSignal) =>
  String(
    await bash()?.execute({ command, timeoutMs } as never, ctxWith(signal)),
  );

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-shell-"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  asked.length = 0;
  allow = true;
});

describe("a command is shown first, then run in the project folder", () => {
  test("it asks with the command itself, then returns the exit code and what it printed", async () => {
    const out = await run("echo hello");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      tool: "bash",
      kind: "command",
      title: "Run command",
      detail: "echo hello",
      callId: "call-3",
      by: "subq",
    });
    expect(out).toBe("Exit code 0.\nstdout:\nhello");
  });

  test("the working directory is the project folder", async () => {
    expect(await run("pwd")).toContain(fs.realpathSync(dir));
  });

  test("a failing command is reported, not thrown: its exit code and its stderr", async () => {
    const out = await run("echo oops >&2; exit 3");
    expect(out).toContain("Exit code 3.");
    expect(out).toContain("stderr:\noops");
    expect(await run("true")).toBe("Exit code 0.\n(no output)");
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
