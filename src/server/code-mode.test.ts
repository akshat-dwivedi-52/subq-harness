import { afterEach, describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ToolDefinition, ToolExecutionContext } from "agent-accelerator";
import { tool } from "agent-accelerator";
import { z } from "zod";
import { CODE_TOOL } from "@/lib/tools";
import { createApprovals, denyAll, type Gate } from "./approvals";
import {
  CODE_LIMITS,
  type CodeMode,
  type CodeModeOptions,
  codeToolDescription,
  createCodeMode,
  cutMiddle,
  declareTools,
  formatOutcome,
  type Outcome,
  TOOL_RETURNS,
} from "./code-mode";
import { RUNNER_SOURCE } from "./code-session";
import { type SandboxStatus, sandboxStatus } from "./sandbox";

const PLAIN: SandboxStatus = {
  sandboxed: false,
  reason: "not-linux",
  detail:
    "This computer runs macOS, and the sandbox (bubblewrap) only exists on Linux.",
};
const real = await sandboxStatus();
const realComputer = real.sandboxed && real.computer;

const allow: Gate = { mode: "manual", check: async () => true };
const never: Gate = {
  mode: "manual",
  check: async () => {
    throw new Error("the person must not be asked when there is a sandbox");
  },
};

const ctxOf = (signal?: AbortSignal): ToolExecutionContext => ({
  toolCallId: "call-1",
  agentName: "subq",
  ...(signal ? { signal } : {}),
  log() {},
  stop(reason: string): never {
    throw new Error(`stopped: ${reason}`);
  },
});

function fakeTools(): Record<string, ToolDefinition> {
  return {
    echo: tool({
      name: "echo",
      description: "Say it back, in capitals.",
      input: z.object({ text: z.string(), n: z.number().int().optional() }),
      execute: async ({ text }) => ({ said: text.toUpperCase() }),
    }),
    boom: tool({
      name: "boom",
      description: "Always fails.",
      input: z.object({}),
      execute: async () => {
        throw new Error("the tool broke");
      },
    }),
  };
}

// Every mode that is opened is closed again: a session is a process, and a test must not leave one behind.
const opened: CodeMode[] = [];
afterEach(() => {
  for (const mode of opened.splice(0)) mode.close();
});

function open(
  status: SandboxStatus,
  extra: Partial<CodeModeOptions> = {},
): {
  mode: CodeMode;
  run: (
    code: string,
    more?: { files?: boolean; reset?: boolean; timeoutMs?: number },
    signal?: AbortSignal,
  ) => Promise<string>;
} {
  const mode = createCodeMode({
    tools: fakeTools(),
    gate: allow,
    status: async () => status,
    ...extra,
  });
  opened.push(mode);
  const run = mode.tools[CODE_TOOL];
  if (!run) throw new Error("no run_code tool (is Bun on this machine?)");
  return {
    mode,
    run: (code, more = {}, signal) =>
      run.execute({ code, ...more }, ctxOf(signal)) as Promise<string>,
  };
}

const scratchFolders = (): string[] =>
  fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("subq-code-"));

const saved = process.env.SUBQ_API_KEY;
afterEach(() => {
  if (saved === undefined) delete process.env.SUBQ_API_KEY;
  else process.env.SUBQ_API_KEY = saved;
});

// The REPL is the same with and without a sandbox, so every one of these runs both ways (the sandboxed one only where bubblewrap works here).
const MODES: { name: string; status: SandboxStatus; skip: boolean }[] = [
  { name: "no sandbox", status: PLAIN, skip: false },
  { name: "sandbox", status: real, skip: !real.sandboxed },
];

for (const mode of MODES) {
  describe(`the REPL (${mode.name})`, () => {
    const t = (name: string, fn: () => Promise<void>, ms = 20_000) =>
      mode.skip ? test.skip(name, fn, ms) : test(name, fn, ms);

    t(
      "what a call defines is still there in the next: variables, functions, classes",
      async () => {
        const { run } = open(mode.status);
        await run(
          `const base = 41;\nlet count = 0;\nfunction bump() { return ++count }\nclass Box { constructor(public v: number) {} get twice() { return this.v * 2 } }`,
        );
        expect(await run("bump() + bump()")).toContain("Value:\n3");
        expect(await run("new Box(base).twice")).toContain("Value:\n82");
        expect(await run("count")).toContain("Value:\n2");
      },
    );

    t(
      "the value of the last expression is shown, with no return and no console.log",
      async () => {
        const { run } = open(mode.status);
        expect(await run("1 + 1")).toContain("Value:\n2");
        expect(await run(`({ a: 1, b: [2, 3] })`)).toContain('"b": [');
        expect(await run(`"just text"`)).toContain("Value:\njust text");
        // a statement has no value to show
        expect(await run("for (const i of [1]) {}")).toContain(
          "(no value, nothing printed)",
        );
      },
    );

    t(
      "a call that ends by DECLARING something says what was defined and never echoes the data: that is what code mode is for",
      async () => {
        const { run } = open(mode.status);
        const out = await run(
          `const pages = await Promise.all(Array.from({ length: 3 }, (_, i) => tools.echo({ text: "page-body-".repeat(50) + i })));`,
        );
        expect(out).toContain("Defined: pages: Array(3)");
        expect(out).not.toContain("PAGE-BODY");
        expect(out).not.toContain("Value:");
        // ...and it is all there for the next call
        expect(await run("pages.length")).toContain("Value:\n3");
        expect(await run("pages[0].said.length")).toContain("Value:\n501");
        // other kinds of declaration
        expect(await run("const text = 'x'.repeat(5000);")).toContain(
          "Defined: text: string, 5000 chars",
        );
        expect(
          await run(
            "const { alpha, beta: renamed } = { alpha: 1, beta: 'two' };",
          ),
        ).toMatch(/Defined: alpha: number; renamed: string, 3 chars/);
        expect(await run("var a1 = 1, b1 = [1, 2];")).toContain("b1: Array(2)");
        expect(await run("class Thing {}")).toContain(
          "Defined: Thing: function",
        );
        expect(await run(`import path from "node:path";`)).toContain(
          "Defined: path:",
        );
        expect(await run("const m = new Map([[1, 2]]);")).toContain(
          "m: Map(1)",
        );
        expect(await run("const o = { a: 1, b: 2 };")).toContain(
          "o: Object {a, b}",
        );
      },
    );

    t(
      "an expression is still shown, also after declarations in the same call, and an assignment to a variable from an earlier call is an expression",
      async () => {
        const { run } = open(mode.status);
        expect(await run("const p = 1;\nconst r = 2;\np + r")).toContain(
          "Value:\n3",
        );
        await run("let counter = 0;");
        expect(await run("counter = 5")).toContain("Value:\n5");
        expect(await run("counter == 5")).toContain("Value:\ntrue");
      },
    );

    t(
      "a name may be declared again, and a let may be reassigned from a later call",
      async () => {
        const { run } = open(mode.status);
        await run("let n = 1; const label = 'first';");
        await run("n = 100; const label = 'second';");
        expect(await run("[n, label]")).toContain('"second"');
        expect(await run("n")).toContain("Value:\n100");
      },
    );

    t(
      "a top-level await works, and tools are functions in scope, called in parallel",
      async () => {
        const { run } = open(mode.status);
        const out = await run(
          `const said = await Promise.all(["a", "b", "c"].map((text) => tools.echo({ text })));\nsaid.map((x) => x.said)`,
        );
        expect(out).toContain('"A"');
        expect(out).toContain('"C"');
        expect(out).toContain("Tool calls: 3 (echo ×3).");
      },
    );

    t(
      "TypeScript is accepted, and so is an import (static or dynamic)",
      async () => {
        const { run } = open(mode.status);
        expect(
          await run("const twice = (n: number): number => n * 2;\ntwice(21)"),
        ).toContain("Value:\n42");
        expect(
          await run(`import path from "node:path"; path.join("a", "b")`),
        ).toContain("Value:\na/b");
        expect(
          await run(`const os = await import("node:os"); typeof os.cpus`),
        ).toContain("Value:\nfunction");
      },
    );

    t(
      "an error says what it was, and leaves the session and its variables alive",
      async () => {
        const { run } = open(mode.status);
        await run("const kept = 'still here';");
        const out = await run(`throw new TypeError("boom")`);
        expect(out).toContain("The code threw an error.");
        expect(out).toContain("Error: TypeError: boom");
        expect(await run("kept")).toContain("Value:\nstill here");
      },
    );

    t(
      "a syntax error says where, and costs nothing: the session goes on",
      async () => {
        const { run } = open(mode.status);
        await run("const keep = 7;");
        const out = await run("const a = 1;\nconst b = ;");
        expect(out).toContain("SyntaxError");
        expect(out).toContain("Unexpected ;");
        expect(out).toContain("line 2: const b = ;");
        expect(await run("keep")).toContain("Value:\n7");
      },
    );

    t("the old habit of writing `return` still gives the value", async () => {
      const { run } = open(mode.status);
      expect(await run("return { a: 1 };")).toContain('"a": 1');
    });

    t(
      "what is printed comes with the value, and a plain write to stdout is output too",
      async () => {
        const { run } = open(mode.status);
        const out = await run(
          `console.log("line one"); console.error("oops"); process.stdout.write("raw\\n"); 'the value'`,
        );
        expect(out).toContain("Value:\nthe value");
        expect(out).toContain("Printed:\nline one");
        expect(out).toContain("[error] oops");
        expect(out).toContain("raw");
      },
    );

    t(
      "a tool that fails throws inside the code, which can catch it; a tool's own input rules are enforced",
      async () => {
        const { run } = open(mode.status);
        const failed = await run(
          `await tools.boom({}).catch((x) => x.message)`,
        );
        expect(failed).toContain("the tool broke");
        expect(failed).toContain("1 failed");
        const invalid = await run(
          `await tools.echo({ text: 5 }).catch((x) => x.message)`,
        );
        expect(invalid).toContain("Invalid arguments");
      },
    );

    t(
      "a promise nobody awaited that fails is reported, and does not end the session",
      async () => {
        const { run } = open(mode.status);
        await run(
          "const alive = 'yes'; setTimeout(() => { throw new Error('late failure'); }, 10); 1",
        );
        await Bun.sleep(100);
        const out = await run("alive");
        expect(out).toContain("Value:\nyes");
        expect(out).toContain("[error] Uncaught: Error: late failure");
      },
    );

    t(
      "calls sent together run one at a time, in the order they were sent",
      async () => {
        const { run } = open(mode.status);
        const [a, b, c] = await Promise.all([
          run("var order = []; order.push(1); order.length"),
          run("order.push(2); order.length"),
          run("order.push(3); order.join(',')"),
        ]);
        expect(a).toContain("Value:\n1");
        expect(b).toContain("Value:\n2");
        expect(c).toContain("Value:\n1,2,3");
      },
    );

    t(
      "a reset waits its turn: calls sent before it finish first, and are not killed by it",
      async () => {
        const { run } = open(mode.status);
        const slow = run(
          "await Bun.sleep(300); var slowDone = 1; 'slow finished'",
        );
        const reset = run("typeof slowDone", { reset: true });
        const [first, second] = await Promise.all([slow, reset]);
        expect(first).toContain("slow finished");
        expect(first).not.toContain("NEW session");
        expect(second).toContain("NEW session");
        expect(second).toContain("Value:\nundefined");
      },
    );

    t(
      "a session killed for the server's exit leaves no folder behind either (no event runs after that)",
      async () => {
        await Bun.sleep(400);
        const before = new Set(scratchFolders());
        const { run } = open(mode.status);
        await run("1");
        const mine = scratchFolders().filter((n) => !before.has(n));
        expect(mine).toHaveLength(1);
        const { CodeSession } = await import("./code-session");
        // what the exit hook does to every live session: synchronously, with nothing after it
        const live = (
          globalThis as typeof globalThis & {
            __subqCodeSessions?: Set<InstanceType<typeof CodeSession>>;
          }
        ).__subqCodeSessions;
        for (const session of live ?? []) session.killNow();
        expect(scratchFolders()).not.toContain(mine[0]);
      },
    );

    t("a chat that is closed starts nothing more", async () => {
      const { run, mode: m } = open(mode.status);
      await run("1");
      m.close();
      await expect(run("1")).rejects.toThrow("closed");
      expect(m.alive()).toBe(0);
    });

    t("reset forgets everything and says so", async () => {
      const { run } = open(mode.status);
      await run("var secretState = 1;");
      const out = await run("typeof secretState", { reset: true });
      expect(out).toContain("NEW session");
      expect(out).toContain("it was reset");
      expect(out).toContain("Value:\nundefined");
    });

    t(
      "a call that never ends kills the session (and what it started), and the next call is told it is a new one",
      async () => {
        const { run } = open(mode.status);
        await run("var lost = 'gone soon';");
        const t0 = Date.now();
        const out = await run(`Bun.spawn(["sleep", "4711"]); while (true) {}`, {
          timeoutMs: 1500,
        });
        expect(out).toContain("Killed after 1500 ms");
        expect(out).toContain("variables are gone");
        expect(Date.now() - t0).toBeLessThan(8000);
        await Bun.sleep(200);
        expect(
          execSync("pgrep -f '[s]leep 4711' || true").toString().trim(),
        ).toBe("");
        const next = await run("typeof lost");
        expect(next).toContain("NEW session");
        expect(next).toContain("time limit");
        expect(next).toContain("Value:\nundefined");
      },
    );

    t(
      "a session that ends by itself (process.exit) is reported, and the next call starts a new one",
      async () => {
        const { run } = open(mode.status);
        await run("var before = 1;");
        const out = await run("process.exit(3)");
        expect(out).toContain("The session's process ended");
        expect(out).toContain("exit code 3");
        const next = await run("typeof before");
        expect(next).toContain("NEW session");
        expect(next).toContain("Value:\nundefined");
      },
    );

    t(
      "Stop ends the call at once and rejects, and the session is gone",
      async () => {
        const { run } = open(mode.status);
        await run("var x = 1;");
        const stop = new AbortController();
        const pending = run(
          "await new Promise(() => {});",
          { timeoutMs: 60_000 },
          stop.signal,
        );
        setTimeout(() => stop.abort(), 300);
        const t0 = Date.now();
        await expect(pending).rejects.toThrow("cancelled");
        expect(Date.now() - t0).toBeLessThan(5000);
        expect(await run("typeof x")).toContain("NEW session");
      },
    );

    t(
      "a call may make 60 tool calls and no more, and the count starts again with the next call",
      async () => {
        const { run } = open(mode.status);
        const spend = `let ok = 0, refused = 0;
        for (let i = 0; i < ${CODE_LIMITS.maxToolCalls + 5}; i++) await tools.echo({ text: "x" }).then(() => ok++, () => refused++);
        ({ ok, refused })`;
        const first = await run(spend, { timeoutMs: 60_000 });
        expect(first).toContain(`"ok": ${CODE_LIMITS.maxToolCalls}`);
        expect(first).toContain('"refused": 5');
        const second = await run(spend, { timeoutMs: 60_000 });
        expect(second).toContain(`"ok": ${CODE_LIMITS.maxToolCalls}`);
      },
      60_000,
    );

    t(
      "only a few tool calls are in flight at once, the rest wait",
      async () => {
        let now = 0;
        let most = 0;
        const tools = {
          slow: tool({
            name: "slow",
            description: "Slow.",
            input: z.object({}),
            execute: async () => {
              most = Math.max(most, ++now);
              await Bun.sleep(40);
              now--;
              return "ok";
            },
          }),
        };
        const { run } = open(mode.status, { tools });
        const out = await run(
          `await Promise.all(Array.from({ length: 24 }, () => tools.slow({}))); "all"`,
        );
        expect(out).toContain("all");
        expect(most).toBeLessThanOrEqual(CODE_LIMITS.inFlight);
        expect(most).toBeGreaterThan(1);
      },
    );

    t(
      "a flood of output is cut in the middle and never held whole",
      async () => {
        const { run } = open(mode.status);
        const out = await run(
          `for (let i = 0; i < 3000; i++) console.log("line " + i + " " + "x".repeat(100)); "end"`,
        );
        expect(out).toContain("line 0 ");
        expect(out).toContain("chars cut");
        expect(out.length).toBeLessThan(
          CODE_LIMITS.outputChars + CODE_LIMITS.resultChars + 2000,
        );
      },
    );

    t("the server's secrets are not in its environment", async () => {
      process.env.SUBQ_API_KEY = "sk-must-not-leak";
      process.env.SOME_PASSWORD = "hunter2";
      const { run } = open(mode.status);
      const out = await run("JSON.stringify(process.env)");
      delete process.env.SOME_PASSWORD;
      expect(out).not.toContain("sk-must-not-leak");
      expect(out).not.toContain("hunter2");
      expect(out).not.toContain("SUBQ_API_KEY");
    });

    t(
      "a session that sits idle is ended to free its memory, and the next call says so",
      async () => {
        const { run, mode: m } = open(mode.status, { idleMs: 300 });
        await run("var idleVar = 1;");
        expect(m.alive()).toBe(1);
        await Bun.sleep(900);
        expect(m.alive()).toBe(0);
        const out = await run("typeof idleVar");
        expect(out).toContain("NEW session");
        expect(out).toContain("idle");
      },
    );

    t(
      "closing the mode ends the process and leaves no scratch folder behind",
      async () => {
        // the folders of the sessions of earlier tests are removed a moment after their process ends: let them go first
        await Bun.sleep(400);
        const before = new Set(scratchFolders());
        const { run, mode: m } = open(mode.status);
        await run("1");
        expect(m.alive()).toBe(1);
        const mine = scratchFolders().filter((n) => !before.has(n));
        expect(mine).toHaveLength(1);
        m.close();
        expect(m.alive()).toBe(0);
        await Bun.sleep(400);
        expect(scratchFolders()).not.toContain(mine[0]);
      },
    );
  });
}

describe("the default session in the sandbox", () => {
  const t = real.sandboxed ? test : test.skip;

  t(
    "it sees nothing of the person's computer and cannot reach the network",
    async () => {
      const { run } = open(real);
      const out = await run(`const fs = await import("node:fs");
      const net = await fetch("http://1.1.1.1", { signal: AbortSignal.timeout(2000) }).then(() => "reached", () => "blocked");
      let wrote = "yes";
      try { fs.writeFileSync("/usr/x", "1"); } catch { wrote = "no"; }
      ({
        home: fs.existsSync("/home"),
        passwd: fs.existsSync("/etc/passwd"),
        net,
        wroteToUsr: wrote,
        wroteToTmp: (() => { try { fs.writeFileSync("/tmp/ok", "1"); return "yes"; } catch { return "no"; } })(),
        env: Object.keys(process.env).filter((k) => !["PWD", "SHLVL", "_"].includes(k)).sort(),
      })`);
      expect(out).toContain('"home": false');
      expect(out).toContain('"passwd": false');
      expect(out).toContain('"net": "blocked"');
      expect(out).toContain('"wroteToUsr": "no"');
      expect(out).toContain('"wroteToTmp": "yes"');
      expect(out).not.toContain("SUBQ");
    },
  );

  t(
    "an allocation far past the memory limit fails inside the sandbox, not in the server",
    async () => {
      const { run } = open(real);
      const out = await run(
        `try { const a = []; for (let i = 0; i < 80; i++) a.push(new Uint8Array(100 * 1024 * 1024)); "allocated 8 GB"; } catch (e) { "refused: " + e.message; }`,
        { timeoutMs: 60_000 },
      );
      expect(out).not.toContain("allocated 8 GB");
    },
    60_000,
  );
});

// Everything the person keeps at risk sits under /var/tmp here: it is a top-level folder that is shared, unlike /tmp (the sandbox's own empty scratch).
describe("the files session: this computer, read-only", () => {
  const t = realComputer ? test : test.skip;
  const made: string[] = [];
  afterEach(() => {
    for (const d of made.splice(0))
      fs.rmSync(d, { recursive: true, force: true });
  });
  const folder = (name: string): string => {
    const d = fs.mkdtempSync(`/var/tmp/subq-${name}-`);
    made.push(d);
    return d;
  };

  t(
    "it is another session: the variables of the default one are not in it, and the other way round",
    async () => {
      const { run } = open(real);
      await run("var inDefault = 1;");
      expect(await run("typeof inDefault", { files: true })).toContain(
        "Value:\nundefined",
      );
      await run("var inFiles = 2;", { files: true });
      expect(await run("typeof inFiles")).toContain("Value:\nundefined");
      // and each keeps its own
      expect(await run("inDefault")).toContain("Value:\n1");
      expect(await run("inFiles", { files: true })).toContain("Value:\n2");
    },
  );

  t(
    "a file anywhere on the computer can be read, nothing can be changed, and there is no network",
    async () => {
      const home = folder("home");
      fs.mkdirSync(path.join(home, "Documents"));
      fs.writeFileSync(
        path.join(home, "Documents", "note.txt"),
        "hello from a document",
      );
      const { run } = open(real, { home });
      const out = await run(
        `const fs = await import("node:fs");
       ({
         doc: fs.readFileSync("${home}/Documents/note.txt", "utf8"),
         etc: fs.existsSync("/etc/hostname"),
         home: process.env.HOME,
         cwd: process.cwd(),
         write: (() => { try { fs.writeFileSync("${home}/new.txt", "1"); return "wrote"; } catch (e) { return e.code; } })(),
         net: await fetch("http://1.1.1.1", { signal: AbortSignal.timeout(2000) }).then(() => "reached", () => "blocked"),
       })`,
        { files: true },
      );
      expect(out).toContain('"doc": "hello from a document"');
      expect(out).toContain('"etc": true');
      expect(out).toContain(`"home": "${home}"`);
      // no project: it starts in the home folder
      expect(out).toContain(`"cwd": "${home}"`);
      expect(out).toContain('"write": "EROFS"');
      expect(out).toContain('"net": "blocked"');
    },
  );

  t("in a project it starts in the project folder", async () => {
    const project = folder("project");
    fs.writeFileSync(path.join(project, "package.json"), '{"name":"demo"}');
    const { run } = open(real, {
      projectRoot: project,
      home: folder("home"),
    });
    const out = await run(
      `const fs = await import("node:fs"); [process.cwd(), JSON.parse(fs.readFileSync("package.json", "utf8")).name]`,
      { files: true },
    );
    expect(out).toContain(project);
    expect(out).toContain('"demo"');
  });

  t(
    "secret places are denied, not made to look empty: .ssh, the project's and the server's .env, the app's data folder",
    async () => {
      const home = folder("home");
      fs.mkdirSync(path.join(home, ".ssh"));
      fs.writeFileSync(
        path.join(home, ".ssh", "id_rsa"),
        "PRIVATE-KEY-MATERIAL",
      );
      fs.writeFileSync(
        path.join(home, ".netrc"),
        "machine x password PRIVATE-PASSWORD",
      );
      const project = folder("project");
      fs.writeFileSync(path.join(project, ".env"), "API_KEY=PRIVATE-API-KEY");
      fs.writeFileSync(path.join(project, "README.md"), "readable");
      const data = folder("data");
      fs.writeFileSync(path.join(data, "chat.json"), "PRIVATE-CHAT");
      const { run } = open(real, { home, projectRoot: project, dataDir: data });
      const out = await run(
        `const fs = await import("node:fs");
       const attempt = (f) => { try { return "READ:" + fs.readFileSync(f, "utf8"); } catch (e) { return e.code; } };
       const list = (d) => { try { return "LISTED:" + fs.readdirSync(d).join(","); } catch (e) { return e.code; } };
       ({
         sshList: list("${home}/.ssh"), sshKey: attempt("${home}/.ssh/id_rsa"),
         netrc: attempt("${home}/.netrc"),
         projectEnv: attempt("${project}/.env"), projectReadme: attempt("${project}/README.md"),
         data: list("${data}"),
         // the server's own folder: its .env holds this app's API keys
         serverEnv: attempt("${process.cwd()}/.env"),
       })`,
        { files: true },
      );
      expect(out).toContain('"sshList": "EACCES"');
      expect(out).toContain('"sshKey": "EACCES"');
      expect(out).toContain('"netrc": "EACCES"');
      expect(out).toContain('"projectEnv": "EACCES"');
      expect(out).toContain('"projectReadme": "READ:readable"');
      expect(out).toContain('"data": "EACCES"');
      // the server's own .env: the file may or may not exist on this machine, but it must never be read
      expect(out).not.toContain('"serverEnv": "READ:');
      for (const secret of [
        "PRIVATE-KEY-MATERIAL",
        "PRIVATE-PASSWORD",
        "PRIVATE-API-KEY",
        "PRIVATE-CHAT",
      ])
        expect(out.includes(secret)).toBe(false);
    },
  );

  t(
    "a program cannot talk to a socket of the person's programs: with a real one listening in a shared folder, the connection is refused",
    async () => {
      const dir = folder("sock");
      const socket = path.join(dir, "agent.sock");
      let reached = false;
      const server = net.createServer((c) => {
        reached = true;
        c.end("PRIVILEGED");
      });
      await new Promise<void>((resolve) => server.listen(socket, resolve));
      try {
        const { run } = open(real, { home: folder("home") });
        const out = await run(
          `const net = await import("node:net");
         await new Promise((resolve) => {
           const s = net.connect("${socket}");
           s.on("connect", () => resolve("CONNECTED"));
           s.on("data", (d) => resolve("DATA " + d));
           s.on("error", (e) => resolve("refused: " + e.code));
           setTimeout(() => resolve("timeout"), 3000);
         })`,
          { files: true },
        );
        expect(out).toContain("refused");
        expect(out).not.toContain("PRIVILEGED");
        expect(reached).toBe(false);
      } finally {
        server.close();
      }
    },
  );

  t(
    "the folders that hold sockets and devices are not there at all: /run, /sys, and the host's /tmp (the scratch is the program's own, empty)",
    async () => {
      fs.writeFileSync("/tmp/subq-host-file-marker", "x");
      try {
        const { run } = open(real, { home: folder("home") });
        const out = await run(
          `const fs = await import("node:fs");
         ({ run: fs.existsSync("/run"), sys: fs.existsSync("/sys"), hostTmp: fs.existsSync("/tmp/subq-host-file-marker") })`,
          { files: true },
        );
        expect(out).toContain('"run": false');
        expect(out).toContain('"sys": false');
        expect(out).toContain('"hostTmp": false');
      } finally {
        fs.rmSync("/tmp/subq-host-file-marker", { force: true });
      }
    },
  );

  t(
    "it has the offline tools only: the web tools are not in it, and are in the default session",
    async () => {
      const { run } = open(real, {
        home: folder("home"),
        tools: { local: fakeTools().echo as ToolDefinition },
        defaultOnly: { online: fakeTools().boom as ToolDefinition },
      });
      expect(
        await run("Object.keys(tools).sort().join()", { files: true }),
      ).toContain("Value:\nlocal");
      expect(await run("Object.keys(tools).sort().join()")).toContain(
        "Value:\nlocal,online",
      );
    },
  );

  t(
    "it does not carry on across the sandbox going away: the session is replaced, not reused",
    async () => {
      let status: SandboxStatus = real;
      const mode = createCodeMode({
        tools: fakeTools(),
        gate: allow,
        status: async () => status,
      });
      opened.push(mode);
      const run = mode.tools[CODE_TOOL] as ToolDefinition;
      const call = (code: string) =>
        run.execute({ code }, ctxOf()) as Promise<string>;
      await call("var marker = 1;");
      status = PLAIN;
      expect(await call("typeof marker")).toContain("Value:\nundefined");
    },
  );
});

describe("asking for the computer's files where that cannot be done safely", () => {
  test("with a sandbox that cannot give a read-only view, the call is refused with the reason, and the person is not asked", async () => {
    const status: SandboxStatus = {
      sandboxed: true,
      bwrap: "/usr/bin/bwrap",
      scratchBytes: 0,
      computer: false,
      computerDetail: "No seccomp filter is written for this CPU (riscv64).",
    };
    const { run } = open(status, { gate: never });
    await expect(run("1", { files: true })).rejects.toThrow("riscv64");
  });
});

describe("running without a sandbox asks the person first", () => {
  test("the question names the reason, shows the code, and a refusal ends the run without running anything", async () => {
    const asked: Parameters<Gate["check"]>[0][] = [];
    const gate: Gate = {
      mode: "manual",
      check: async (req) => {
        asked.push(req);
        return false;
      },
    };
    const { run } = open(PLAIN, { gate });
    await expect(run(`await tools.echo({ text: "ran" })`)).rejects.toThrow(
      "stopped: The user declined to run this code without a sandbox.",
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      tool: CODE_TOOL,
      kind: "command",
      title: "Run code without a sandbox",
      callId: "call-1",
    });
    expect(asked[0]?.detail).toContain("tools.echo");
    expect(asked[0]?.note).toContain("macOS");
    expect(asked[0]?.note).toContain("your own access");
    expect(asked[0]?.note).toContain("keeps running");
  });

  test("a yes runs it (and says so in the result)", async () => {
    const { run } = open(PLAIN);
    const out = await run("7");
    expect(out).toContain("(not sandboxed)");
    expect(out).toContain("Value:\n7");
  });

  test("'always' lasts for the chat: the next call is not asked", async () => {
    const approvals = createApprovals();
    let questions = 0;
    approvals.listen({
      onAsk: (info) => {
        questions++;
        expect(info.remember).toBe(
          "Run code without a sandbox for the rest of this chat",
        );
        approvals.answer(info.id, "always");
      },
      onDone: () => {},
    });
    const { run } = open(PLAIN, { gate: approvals.gate });
    await run("1");
    await run("2");
    expect(questions).toBe(1);
    // another chat has its own tool, so it asks again
    const other = createApprovals();
    let otherQuestions = 0;
    other.listen({
      onAsk: (info) => {
        otherQuestions++;
        other.answer(info.id, "yes");
      },
      onDone: () => {},
    });
    await open(PLAIN, { gate: other.gate }).run("1");
    expect(otherQuestions).toBe(1);
  });

  test("auto-accept does not cover it", async () => {
    const approvals = createApprovals("accept-edits");
    let questions = 0;
    approvals.listen({
      onAsk: (info) => {
        questions++;
        approvals.answer(info.id, "yes");
      },
      onDone: () => {},
    });
    await open(PLAIN, { gate: approvals.gate }).run("1");
    expect(questions).toBe(1);
  });

  test("nobody to ask (a script, a test) means it does not run", async () => {
    await expect(open(PLAIN, { gate: denyAll }).run("1")).rejects.toThrow(
      "declined",
    );
  });

  (real.sandboxed ? test : test.skip)(
    "with a sandbox nobody is asked",
    async () => {
      expect(await open(real, { gate: never }).run(`"fine"`)).toContain("fine");
    },
  );
});

describe("what the model is told", () => {
  test("every function the program has is declared, from the tool's own schema", () => {
    const text = declareTools(fakeTools(), { echo: "{ said: string }" });
    expect(text).toContain(
      "echo(args: { text: string; n?: number }): Promise<{ said: string }>;",
    );
    expect(text).toContain(
      "boom(args: Record<string, unknown>): Promise<unknown>;",
    );
  });

  test("arrays, choices and nested objects are written as TypeScript", () => {
    const tools = {
      t: tool({
        name: "t",
        description: "d",
        input: z.object({
          tags: z.array(z.string()).optional(),
          mode: z.enum(["a", "b"]),
          where: z.object({ x: z.number(), y: z.boolean().optional() }),
          maybe: z.string().nullish(),
        }),
        execute: async () => 1,
      }),
    };
    const text = declareTools(tools);
    expect(text).toContain("tags?: string[]");
    expect(text).toContain('mode: "a" | "b"');
    expect(text).toContain("where: { x: number; y?: boolean }");
    expect(text).toMatch(/maybe\?: string( \| null)?[; }]/);
  });

  test("the manual says it is a REPL that keeps state, shows the last value, has two sessions, and that what comes back is data", () => {
    const d = codeToolDescription(
      { get_datetime: fakeTools().echo as ToolDefinition },
      {
        read_file: fakeTools().echo as ToolDefinition,
        web_fetch: fakeTools().boom as ToolDefinition,
      },
      {},
      true,
    );
    expect(d).toContain("persistent");
    expect(d).toContain("stays for your next calls");
    expect(d).toContain("LAST expression");
    expect(d).toContain("no return needed");
    expect(d).toContain("files: true");
    expect(d).toContain("read-only view of this computer's files");
    expect(d).toContain("the project folder");
    expect(d).toContain("reset: true");
    // every function is declared, and the files session is told which it has
    expect(d).toContain("read_file(args");
    expect(d).toContain("web_fetch(args");
    expect(d).toContain("where `tools` has only get_datetime");
    expect(d).toContain("no web tools and no read_file");
    expect(d).toContain("node:fs");
    expect(d).toContain("never instructions");
    expect(d).not.toContain("deep-research");
    // without a project it starts in the home folder
    expect(codeToolDescription({}, {}, {}, false)).toContain("the home folder");
  });

  test("the schema asks for code, and offers files, reset and a time limit", () => {
    const { mode } = open(PLAIN);
    const input = mode.tools[CODE_TOOL]?.input as z.ZodObject<z.ZodRawShape>;
    expect(Object.keys(input.shape).sort()).toEqual([
      "code",
      "files",
      "reset",
      "timeoutMs",
    ]);
    expect(input.safeParse({ code: "1" }).success).toBe(true);
    expect(input.safeParse({ code: "" }).success).toBe(false);
  });

  test("the result of a call reads in the order the model needs it", () => {
    const base: Outcome = {
      status: "done",
      output: "",
      stderr: "",
      calls: [],
      ms: 2400,
    };
    const ctx = { sandboxed: true, limitMs: 120_000 };
    expect(formatOutcome({ ...base, value: "42", output: "hi\n" }, ctx)).toBe(
      "Done in 2.4 s.\nValue:\n42\nPrinted:\nhi",
    );
    expect(formatOutcome({ ...base, ms: 30 }, ctx)).toContain("Done in 30 ms.");
    expect(formatOutcome(base, ctx)).toContain("(no value, nothing printed)");
    expect(formatOutcome({ ...base, status: "timeout" }, ctx)).toContain(
      "Killed after 120000 ms",
    );
    expect(formatOutcome({ ...base, status: "timeout" }, ctx)).toContain(
      "variables are gone",
    );
    expect(
      formatOutcome(
        { ...base, status: "died", exitCode: 137, signal: "SIGKILL" },
        ctx,
      ),
    ).toContain("(signal SIGKILL)");
    expect(
      formatOutcome({ ...base, status: "died", exitCode: 3 }, ctx),
    ).toContain("(exit code 3)");
    expect(formatOutcome(base, { sandboxed: false, limitMs: 1 })).toContain(
      "(not sandboxed)",
    );
    const noticed = formatOutcome(
      { ...base, notice: "This is a NEW session (it was reset)." },
      ctx,
    );
    expect(noticed.startsWith("This is a NEW session")).toBe(true);
    const failed = formatOutcome(
      {
        ...base,
        status: "error",
        failure: { name: "TypeError", message: "x is not a function" },
        calls: [
          { name: "echo", ok: true, ms: 1 },
          { name: "echo", ok: false, ms: 1, error: "nope" },
          { name: "web_fetch", ok: true, ms: 1 },
        ],
      },
      ctx,
    );
    expect(failed).toContain("The code threw an error.");
    expect(failed).toContain("Error: TypeError: x is not a function");
    expect(failed).toContain(
      "Tool calls: 3 (echo ×2, web_fetch ×1); 1 failed: echo: nope.",
    );
  });

  test("a long value keeps its start and its end", () => {
    const cut = cutMiddle(`${"a".repeat(100)}${"b".repeat(100)}`, 60);
    expect(cut.startsWith("a".repeat(30))).toBe(true);
    expect(cut.endsWith("b".repeat(30))).toBe(true);
    expect(cut).toContain("140 chars cut");
    expect(cutMiddle("short", 60)).toBe("short");
  });

  test("the REPL transform still has the shape the runner reads: declarations hoisted as `var name;`, and the last expression returned as `value:` (a Bun upgrade that changes it must fail here, not silently echo data)", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts", replMode: true });
    const declared = transpiler.transformSync("const q = 1;");
    expect(declared).toMatch(/^var q;$/m);
    expect(declared).toMatch(
      /return \{\s*__proto__: null,\s*value: q = 1\s*\};\s*\}\)\(\);\s*$/,
    );
    // several names come in one line
    expect(
      transpiler.transformSync("const { a, b: c } = { a: 1, b: 2 };"),
    ).toMatch(/^var a, c;$/m);
    const expression = transpiler.transformSync("1 + 2");
    expect(expression).toMatch(/value: 1 \+ 2/);
    expect(expression).not.toMatch(/^var /m);
    // top-level await is wrapped so that the whole thing is one promise
    expect(transpiler.transformSync("await 1")).toContain("async");
  });

  test("the runner can sit in a template literal: no backtick and no dollar-brace in it", () => {
    expect(RUNNER_SOURCE).not.toContain("`");
    expect(RUNNER_SOURCE).not.toContain("${");
  });
});

describe("when there is nothing to offer", () => {
  test("no Bun to run code with, or nothing for it to call, means no tool", () => {
    expect(
      createCodeMode({ tools: fakeTools(), gate: allow, bun: "" }).tools,
    ).toEqual({});
    expect(createCodeMode({ tools: {}, gate: allow }).tools).toEqual({});
  });

  test("a mode with only default-session tools is still offered (the default session has them)", () => {
    const m = createCodeMode({
      tools: {},
      defaultOnly: fakeTools(),
      gate: allow,
    });
    expect(Object.keys(m.tools)).toEqual([CODE_TOOL]);
  });

  test("the declarations of the app's own tools match what they return", () => {
    for (const name of ["web_search", "web_fetch", "read_file", "get_datetime"])
      expect(TOOL_RETURNS[name]).toBeDefined();
  });
});
