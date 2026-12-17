// One REPL session of code mode: a long-lived Bun process (in the sandbox where there is one, sandbox.ts) that evaluates the model's code call after call in ONE global scope, like a notebook.
// What a call defines (a variable, a function, an import) is still there in the next one, the value of its last expression comes back, and an error leaves the session alive. Bun's own REPL
// transform does the language part (`Bun.Transpiler` with `replMode`: declarations become globals that stay, top-level await works, the last expression's value is returned); the rest here
// is what a long-lived process needs around it: a queue (calls run one at a time, in order), the bridge to the chat's tools, a time limit per call, and what happens when the process dies.
//
// A session lives as long as the chat's code mode does (`CodeSession.close`, from `createCodeMode().close()` when the chat's agent closes), and ends earlier on a time limit (a call that never
// ends cannot be interrupted, so its process is killed and the next call starts a fresh one), on Stop, on a crash and after `idleMs` of nothing. The next call then starts a new process and is
// told so (`Outcome.notice`): the model must not believe its variables survived.
//
// A program and the server talk over the child's stdin and stdout, one JSON line each. Server to program: `eval` (a call's code) and `result` (the answer to a tool call). Program to server, each
// line starting with a random nonce so that anything else the code writes is plain output and never mistaken for a message: `call` (a tool it wants), `log`, `done` and `fail`.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolDefinition, ToolExecutionContext } from "agent-accelerator";
import {
  bareEnv,
  bwrapCommand,
  DENIED_FILE,
  type HiddenPaths,
  SANDBOX,
  type SandboxStatus,
  type SandboxView,
} from "./sandbox";
import { seccompFilter } from "./seccomp";
import { Capture, commandEnv } from "./shell";

export const CODE_LIMITS = {
  /** How long one call may run unless the model asks for more, and the most it may ask for. The time spent waiting for tools counts. */
  defaultMs: 120_000,
  maxMs: 600_000,
  /** The longest piece of code the model may send in one call. */
  codeChars: 20_000,
  /** Tool calls one program call may make, and how many may be in flight at once (the rest wait their turn). */
  maxToolCalls: 60,
  inFlight: 8,
  /** What the model gets back from one call: what was printed, the value, and what went to stderr (the start and the end are kept). */
  outputChars: 10_000,
  resultChars: 8_000,
  errorChars: 3_000,
  /** One tool's result handed to a program, as JSON. */
  toolResultChars: 4_000_000,
  /** A line longer than this from the program is plain output, never a message. */
  lineChars: 8_000_000,
  /** A session with nothing to do for this long is ended (its memory goes back); the next call starts a new one. */
  idleMs: 10 * 60_000,
} as const;

// The program that runs INSIDE the sandbox (and, with no sandbox, as a plain Bun process). It is a string and not a file next to this one on purpose: a bundled server cannot read its own
// source files by URL (the SDK's prompts broke that way, see sdk-prompts.ts). No backticks and no dollar-brace in it: it sits in a template literal.
export const RUNNER_SOURCE = String.raw`import { createInterface } from "node:readline";
import { inspect } from "node:util";

const [nonce, namesJson] = process.argv.slice(2);
const writeOut = process.stdout.write.bind(process.stdout);
const send = (message) =>
  new Promise((resolve) => writeOut(nonce + JSON.stringify(message) + "\n", () => resolve()));

// What the code prints goes to the server as messages, so it can tell it from the protocol.
const show = (args) =>
  args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 4, breakLength: 100 }))).join(" ");
for (const level of ["log", "info", "debug", "warn", "error"])
  console[level] = (...args) => {
    void send({ t: "log", level, text: show(args) });
  };

let lastCall = 0;
const waiting = new Map();
const tools = {};
for (const name of JSON.parse(namesJson))
  tools[name] = (args) =>
    new Promise((resolve, reject) => {
      const cid = ++lastCall;
      waiting.set(cid, { resolve, reject });
      send({ t: "call", cid, name, args: args === undefined ? {} : args }).catch(reject);
    });
globalThis.tools = Object.freeze(tools);

// Bun's own REPL transform: declarations become globals that stay for the next call, a top-level await works, and the value of the last expression comes back.
const transpiler = new Bun.Transpiler({ loader: "ts", replMode: true });

const render = (value) => {
  if (value === undefined) return undefined;
  let shown;
  if (typeof value === "string") shown = value;
  else {
    try {
      shown = JSON.stringify(value, null, 1);
    } catch {
      shown = undefined;
    }
    if (shown === undefined) shown = inspect(value, { depth: 4, breakLength: 100 });
  }
  if (shown.length > 1000000) shown = shown.slice(0, 500000) + "\n" + shown.slice(-500000);
  return shown;
};

// A call whose last statement DECLARES something (const pages = await ...) would echo the whole value back, and the point of code mode is that big data stays here. Bun's transform turns
// such a statement into "value: name = <init>" after hoisting "var name;", so an assignment to a name it hoisted means a declaration: say what was defined, not what it holds.
const lastDeclared = (js) => {
  const tail = /return \{\s*__proto__: null,\s*value: ([\s\S]*?)\n\s*\};\s*\}\)\(\);\s*$/.exec(js);
  if (!tail) return undefined;
  const target = /^(?:([A-Za-z_$][\w$]*)|(\{[^=]*\})|(\[[^=]*\]))\s*=(?![=>])/.exec(tail[1].trim());
  if (!target) return undefined;
  // "var a;" for one name, "var a, b;" for several
  const hoisted = new Set([...js.matchAll(/^var ([A-Za-z_$][\w$]*(?:, [A-Za-z_$][\w$]*)*);$/gm)].flatMap((m) => m[1].split(", ")));
  const names = (target[1] ? [target[1]] : target[2] ? target[2].match(/[A-Za-z_$][\w$]*/g) : target[3].match(/[A-Za-z_$][\w$]*/g)) || [];
  const declared = names.filter((n) => hoisted.has(n));
  return declared.length > 0 ? declared : undefined;
};

const shape = (v) => {
  if (v === null) return "null";
  if (Array.isArray(v)) return "Array(" + v.length + ")";
  if (typeof v === "string") return "string, " + v.length + " chars";
  if (typeof v === "function") return "function";
  if (typeof v === "object") {
    const name = v.constructor && v.constructor.name ? v.constructor.name : "object";
    if (v instanceof Map || v instanceof Set) return name + "(" + v.size + ")";
    const keys = Object.keys(v);
    return name + (keys.length > 0 ? " {" + keys.slice(0, 6).join(", ") + (keys.length > 6 ? ", ..." : "") + "}" : "");
  }
  return typeof v;
};

const failure = (id, e) => ({
  t: "fail",
  id,
  name: e && e.position ? "SyntaxError" : e && e.name ? String(e.name) : undefined,
  message: String(e && e.message ? e.message : e),
  line: e && e.position ? e.position.line : undefined,
  lineText: e && e.position ? e.position.lineText : undefined,
});

async function evaluate(id, code) {
  let js;
  try {
    js = transpiler.transformSync(code);
  } catch (e) {
    return send(failure(id, e));
  }
  try {
    const r = await (0, eval)(js);
    // the transform wraps the last expression in an object with no prototype; anything else is what the code itself returned (a habit of writing "return x")
    const wrapped = r !== null && typeof r === "object" && Object.getPrototypeOf(r) === null && "value" in r;
    const declared = wrapped ? lastDeclared(js) : undefined;
    if (declared)
      return send({ t: "done", id, defined: declared.map((n) => n + ": " + shape(globalThis[n])).join("; ") });
    return send({ t: "done", id, value: render(wrapped ? r.value : r) });
  } catch (e) {
    return send(failure(id, e));
  }
}

// A promise nobody awaited that fails, or a timer that throws, must not end the session: it is said in the output, and the REPL goes on.
const stray = (e) => {
  void send({ t: "log", level: "error", text: "Uncaught: " + String(e && e.stack ? e.stack : e).split("\n")[0] });
};
process.on("uncaughtException", stray);
process.on("unhandledRejection", stray);

let queue = Promise.resolve();
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.t === "eval") {
    queue = queue.then(() => evaluate(message.id, message.code));
    return;
  }
  const pending = waiting.get(message.cid);
  if (!pending) return;
  waiting.delete(message.cid);
  if (message.ok) pending.resolve(message.value);
  else pending.reject(new Error(message.error));
});
// the server went away or closed the session
input.on("close", () => process.exit(0));
`;

// ---------------------------------------------------------------------------

export interface CallRecord {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export interface Outcome {
  /** `done`: it ran to its end. `error`: it threw (or did not parse). `timeout`: it was killed at its time limit. `died`: the process ended by itself (a crash, `process.exit`, out of memory). */
  status: "done" | "error" | "timeout" | "died";
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  /** What the code printed (console.log and friends, and anything it wrote to stdout). */
  output: string;
  stderr: string;
  /** The value of the last expression, as text; undefined when there was none. */
  value?: string;
  /** When the last statement DECLARED something instead (`const pages = ...`): what was defined, as names and shapes. The value is not echoed: it may be all the data the model meant to keep out of its context. */
  defined?: string;
  failure?: { name?: string; message: string };
  calls: CallRecord[];
  ms: number;
  /** Said first when this call started a NEW session (the old one was killed, ended or idle): what the model had in its variables is gone. */
  notice?: string;
}

// Text that arrives in pieces, handed on one line at a time. A line that never ends is handed on in pieces of at most `max`.
class Lines {
  private rest = "";
  constructor(
    private readonly max: number,
    private readonly onLine: (line: string) => void,
  ) {}
  push(chunk: string): void {
    const parts = (this.rest + chunk).split("\n");
    this.rest = parts.pop() ?? "";
    for (const line of parts) this.onLine(line);
    if (this.rest.length > this.max) {
      this.onLine(this.rest);
      this.rest = "";
    }
  }
  end(): void {
    if (this.rest) this.onLine(this.rest);
    this.rest = "";
  }
}

class Slots {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
  }
  release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}

const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

// One tool call of a program: the arguments checked against the tool's own schema (a program gets the same refusals the model would), its own time limit, never more than the signal allows.
async function callTool(
  def: ToolDefinition,
  args: unknown,
  parent: ToolExecutionContext,
  n: number,
  signal: AbortSignal,
): Promise<unknown> {
  let input = args;
  const schema = def.input as
    | {
        safeParse?: (v: unknown) => {
          success: boolean;
          data?: unknown;
          error?: { issues?: { path: PropertyKey[]; message: string }[] };
        };
      }
    | undefined;
  if (schema && typeof schema.safeParse === "function") {
    const parsed = schema.safeParse(args);
    if (!parsed.success)
      throw new Error(
        `Invalid arguments: ${(parsed.error?.issues ?? [])
          .slice(0, 3)
          .map(
            (i) => `${i.path.map(String).join(".") || "(input)"} ${i.message}`,
          )
          .join("; ")}`,
      );
    input = parsed.data;
  }
  const limit =
    typeof def.timeoutMs === "number" && def.timeoutMs > 0
      ? def.timeoutMs
      : undefined;
  const callSignal = limit
    ? AbortSignal.any([signal, AbortSignal.timeout(limit)])
    : signal;
  const ctx: ToolExecutionContext = {
    toolCallId: `${parent.toolCallId}.${n}`,
    ...(parent.agentName ? { agentName: parent.agentName } : {}),
    ...(parent.sessionId ? { sessionId: parent.sessionId } : {}),
    signal: callSignal,
    log: () => {},
    stop: () => {
      throw new Error("A program cannot end the run.");
    },
  };
  const work = Promise.resolve(def.execute(input, ctx));
  if (!limit) return work;
  // a tool that ignores its signal is still given up on at its limit
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The tool took longer than ${limit} ms.`)),
      limit + 1000,
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface SessionOptions {
  view: SandboxView;
  /** What the program may call, by name. Fixed for the life of the session (the program is told the names when it starts). */
  tools: Record<string, ToolDefinition>;
  bun: string;
  sandbox: SandboxStatus;
  /** "computer" view only: where it starts, what is hidden from it, and the person's home folder. */
  cwd?: string;
  hidden?: HiddenPaths;
  home?: string;
  /** How long it may sit idle before it is ended (tests; default `CODE_LIMITS.idleMs`). */
  idleMs?: number;
}

export interface EvalOptions {
  timeoutMs: number;
  parent: ToolExecutionContext;
  /** Start the session over first: after the calls sent before this one (they run in order), and before this one's code. */
  reset?: boolean;
}

// One process of a session, with everything that belongs to it alone (a killed one must not be able to talk to the next).
interface Proc {
  child: ChildProcess;
  dir: string;
  nonce: string;
  dead: boolean;
}

interface Current {
  id: number;
  proc: Proc;
  t0: number;
  timedOut: boolean;
  cancelled: boolean;
  value?: string;
  defined?: string;
  failure?: Outcome["failure"];
  finish(status: Outcome["status"], by?: Proc): void;
  /** The call cannot be answered at all (the process could not be started). */
  fail(error: Error): void;
}

// Shared by every copy of this module (a route handler may get its own): the sessions of the whole server, and one exit hook.
const shared = globalThis as typeof globalThis & {
  __subqCodeSessions?: Set<CodeSession>;
  __subqCodeExit?: boolean;
};
shared.__subqCodeSessions ??= new Set<CodeSession>();
const live = shared.__subqCodeSessions;
// Whatever happens to the server, its programs must not outlive it (a sandboxed one also dies with its parent: `--die-with-parent`; a plain one would not).
if (!shared.__subqCodeExit) {
  shared.__subqCodeExit = true;
  process.once("exit", () => {
    for (const session of live) session.killNow();
  });
}

export class CodeSession {
  readonly view: SandboxView;
  private proc?: Proc;
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  /** A call finished in the process that is (or was) running: there are variables a restart would lose. */
  private hadState = false;
  /** Why the process is gone, for the notice at the next start. */
  private lost?: string;
  private inner = new AbortController();
  private readonly slots = new Slots(CODE_LIMITS.inFlight);
  private out = new Capture(CODE_LIMITS.outputChars);
  private err = new Capture(CODE_LIMITS.errorChars);
  private calls: CallRecord[] = [];
  private startedCalls = 0;
  private callSeq = 0;
  private evalSeq = 0;
  private current?: Current;
  private parent?: ToolExecutionContext;
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: SessionOptions) {
    this.view = options.view;
    live.add(this);
  }

  get running(): boolean {
    return this.proc !== undefined && !this.proc.dead;
  }

  /** Whether it runs in the sandbox (a session does not carry on from one mode to the other: the person's answer was about one of them). */
  get sandboxed(): boolean {
    return this.options.sandbox.sandboxed;
  }

  /** Runs `code` in the session (after the calls that were sent before it). Rejects only when the process cannot be started, or the run is stopped. */
  evaluate(code: string, options: EvalOptions): Promise<Outcome> {
    const run = this.chain.then(() => this.runEval(code, options));
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Ends the session for good. */
  close(): void {
    this.closed = true;
    clearTimeout(this.idleTimer);
    this.killAndClean("it was closed");
    live.delete(this);
  }

  /** Kills the process at once and synchronously (the server is exiting: no event will run after this). */
  killNow(): void {
    this.closed = true;
    this.killAndClean("the server stopped");
  }

  // The process's folder is removed when its `close` event arrives, which is too late when the server is exiting; removing it here as well is harmless (the process is being killed).
  private killAndClean(reason: string): void {
    const dir = this.proc?.dir;
    this.kill(reason);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------------------------------------------------------------- the process

  private kill(reason: string): void {
    const proc = this.proc;
    this.inner.abort();
    this.inner = new AbortController();
    if (!proc) return;
    this.proc = undefined;
    proc.dead = true;
    if (this.hadState) this.lost ??= reason;
    try {
      if (proc.child.pid) process.kill(-proc.child.pid, "SIGKILL");
    } catch {
      proc.child.kill("SIGKILL");
    }
  }

  // Starts a process if there is none. Returns what to tell the model when that replaces one that had variables.
  private start(): string | undefined {
    if (this.proc && !this.proc.dead) return undefined;
    const notice = this.hadState
      ? `This is a NEW session (${this.lost ?? "the previous one ended"}): the variables, functions and imports from before are gone.`
      : undefined;
    this.hadState = false;
    this.lost = undefined;
    const o = this.options;
    const nonce = `@@${randomBytes(9).toString("hex")}@@`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-code-"));
    fs.writeFileSync(path.join(dir, "runner.ts"), RUNNER_SOURCE);
    // what a hidden file is replaced by: a file nobody may read
    fs.writeFileSync(path.join(dir, DENIED_FILE), "", { mode: 0o000 });
    const names = JSON.stringify(Object.keys(o.tools));
    const stdio = ["pipe", "pipe", "pipe"] as const;
    let child: ChildProcess;
    if (o.sandbox.sandboxed) {
      const computer = o.view === "computer";
      let filterFd: number | undefined;
      if (computer) {
        const filter = seccompFilter();
        if (!filter) {
          fs.rmSync(dir, { recursive: true, force: true });
          throw new Error(
            "A program cannot be given this computer's files here: no seccomp filter is written for this CPU.",
          );
        }
        const file = path.join(dir, "filter.bpf");
        fs.writeFileSync(file, filter);
        filterFd = fs.openSync(file, "r");
      }
      try {
        child = spawn(
          o.sandbox.bwrap,
          bwrapCommand({
            bun: o.bun,
            workDir: dir,
            scratchBytes: o.sandbox.scratchBytes,
            view: o.view,
            ...(o.hidden ? { hidden: o.hidden } : {}),
            ...(o.home ? { home: o.home } : {}),
            ...(o.cwd ? { cwd: o.cwd } : {}),
            program: [
              SANDBOX.bunPath,
              "--no-install",
              "run",
              `${SANDBOX.workDir}/runner.ts`,
              nonce,
              names,
            ],
          }),
          {
            env: bareEnv(),
            stdio: filterFd !== undefined ? [...stdio, filterFd] : [...stdio],
            detached: true,
          },
        );
      } finally {
        // bubblewrap has its own copy of the descriptor by now
        if (filterFd !== undefined) fs.closeSync(filterFd);
      }
    } else {
      child = spawn(
        o.bun,
        ["--no-install", "run", path.join(dir, "runner.ts"), nonce, names],
        {
          cwd: dir,
          env: commandEnv(process.env) as NodeJS.ProcessEnv,
          stdio: [...stdio],
          detached: true,
        },
      );
    }
    const proc: Proc = { child, dir, nonce, dead: false };
    this.proc = proc;
    const lines = new Lines(CODE_LIMITS.lineChars, (line) =>
      this.onLine(proc, line),
    );
    child.stdout?.setEncoding("utf8").on("data", (c: string) => lines.push(c));
    child.stderr?.setEncoding("utf8").on("data", (c: string) => {
      if (this.proc === proc) this.err.push(c);
    });
    child.stdin?.on("error", () => {});
    child.on("error", (e) => {
      if (this.proc === proc) this.proc = undefined;
      proc.dead = true;
      fs.rmSync(dir, { recursive: true, force: true });
      const cur = this.current;
      if (cur && cur.proc === proc)
        cur.fail(
          new Error(
            (e as NodeJS.ErrnoException).code === "ENOENT"
              ? `${o.sandbox.sandboxed ? "bwrap" : "bun"} was not found, so code cannot run.`
              : `The code could not be started: ${e.message}`,
          ),
        );
    });
    child.on("close", (exitCode, signal) => {
      lines.end();
      const wasCurrent = this.proc === proc;
      proc.dead = true;
      if (wasCurrent) {
        this.proc = undefined;
        this.inner.abort();
        this.inner = new AbortController();
        if (this.hadState || this.current)
          this.lost ??= `its process ended (${signal ?? `exit code ${exitCode}`})`;
      }
      fs.rmSync(dir, { recursive: true, force: true });
      const cur = this.current;
      if (cur && cur.proc === proc) {
        this.exit = { exitCode, signal };
        cur.finish(cur.timedOut ? "timeout" : "died", proc);
      }
    });
    return notice;
  }

  private exit: { exitCode: number | null; signal: NodeJS.Signals | null } = {
    exitCode: null,
    signal: null,
  };

  // ---------------------------------------------------------------- one call

  private async runEval(code: string, o: EvalOptions): Promise<Outcome> {
    if (this.closed) throw new Error("This code session is closed.");
    if (o.parent.signal?.aborted) throw new Error("The code was cancelled.");
    clearTimeout(this.idleTimer);
    if (o.reset) this.kill("it was reset on request");
    let notice: string | undefined;
    try {
      notice = this.start();
    } catch (e) {
      throw new Error(
        (e as NodeJS.ErrnoException).code === "ENOENT"
          ? `${this.options.sandbox.sandboxed ? "bwrap" : "bun"} was not found, so code cannot run.`
          : `The code could not be started: ${errorText(e)}`,
      );
    }
    const proc = this.proc as Proc;
    this.parent = o.parent;
    this.calls = [];
    this.startedCalls = 0;
    const id = ++this.evalSeq;
    const t0 = Date.now();
    return await new Promise<Outcome>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const current: Current = {
        id,
        proc,
        t0,
        timedOut: false,
        cancelled: false,
        fail: () => {},
        finish: (status, by) => {
          if (settled || (by && by !== proc)) return;
          settled = true;
          clearTimeout(timer);
          o.parent.signal?.removeEventListener("abort", onAbort);
          if (this.current === current) this.current = undefined;
          if (current.cancelled)
            return reject(new Error("The code was cancelled."));
          if (status === "done" || status === "error") {
            this.hadState = true;
            this.arm();
          }
          const out = this.out.text();
          const err = this.err.text();
          this.out = new Capture(CODE_LIMITS.outputChars);
          this.err = new Capture(CODE_LIMITS.errorChars);
          resolve({
            status,
            ...(status === "died" || status === "timeout"
              ? { exitCode: this.exit.exitCode, signal: this.exit.signal }
              : {}),
            output: out,
            stderr: err,
            ...(current.value !== undefined ? { value: current.value } : {}),
            ...(current.defined !== undefined
              ? { defined: current.defined }
              : {}),
            ...(current.failure ? { failure: current.failure } : {}),
            // a copy: calls that were still waiting when it ended finish (as cancelled) a moment later
            calls: [...this.calls],
            ms: Date.now() - t0,
            ...(notice ? { notice } : {}),
          });
        },
      };
      current.fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        o.parent.signal?.removeEventListener("abort", onAbort);
        if (this.current === current) this.current = undefined;
        reject(error);
      };
      this.current = current;
      const onAbort = (): void => {
        current.cancelled = true;
        this.kill("it was stopped while running");
      };
      if (o.parent.signal?.aborted) onAbort();
      else o.parent.signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        current.timedOut = true;
        this.kill(
          `the previous call ran past its time limit of ${o.timeoutMs} ms`,
        );
      }, o.timeoutMs);
      if (proc.dead) return current.finish("died");
      proc.child.stdin?.write(`${JSON.stringify({ t: "eval", id, code })}\n`);
    });
  }

  // After a call, the session waits for the next one; with none for a long time it is ended.
  private arm(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.current)
        this.kill(
          "it sat idle for too long, and its process was ended to free memory",
        );
    }, this.options.idleMs ?? CODE_LIMITS.idleMs);
    this.idleTimer.unref?.();
  }

  // ---------------------------------------------------------------- messages from the program

  private onLine(proc: Proc, line: string): void {
    if (this.proc !== proc) return;
    if (line.startsWith(proc.nonce)) {
      try {
        const m = JSON.parse(line.slice(proc.nonce.length)) as {
          t: string;
          id?: number;
          cid?: number;
          name?: string;
          args?: unknown;
          level?: string;
          text?: string;
          value?: string;
          defined?: string;
          message?: string;
          line?: number;
          lineText?: string;
        };
        const cur = this.current;
        if (m.t === "call" && typeof m.cid === "number" && m.name)
          void this.bridge(proc, m.cid, m.name, m.args);
        else if (m.t === "log")
          this.out.push(
            `${m.level === "warn" || m.level === "error" ? `[${m.level}] ` : ""}${m.text ?? ""}\n`,
          );
        else if (m.t === "done" && cur && m.id === cur.id) {
          if (m.value !== undefined) cur.value = m.value;
          if (m.defined !== undefined) cur.defined = m.defined;
          cur.finish("done", proc);
        } else if (m.t === "fail" && cur && m.id === cur.id) {
          const where =
            typeof m.line === "number"
              ? ` (line ${m.line}${m.lineText ? `: ${m.lineText.trim().slice(0, 120)}` : ""})`
              : "";
          cur.failure = {
            ...(m.name ? { name: m.name } : {}),
            message: `${m.message ?? "The code failed."}${where}`,
          };
          cur.finish("error", proc);
        }
        return;
      } catch {
        // not a message after all: it is plain output
      }
    }
    this.out.push(`${line}\n`);
  }

  private async bridge(
    proc: Proc,
    cid: number,
    name: string,
    args: unknown,
  ): Promise<void> {
    const reply = (body: string): void => {
      if (!proc.dead && proc.child.stdin?.writable)
        proc.child.stdin.write(`{"t":"result","cid":${cid},${body}}\n`);
    };
    const failWith = (message: string): void =>
      reply(`"ok":false,"error":${JSON.stringify(message)}`);
    const def = this.options.tools[name];
    if (!def) return failWith(`There is no tool “${name}” here.`);
    if (this.startedCalls >= CODE_LIMITS.maxToolCalls)
      return failWith(
        `This call made too many tool calls (the limit is ${CODE_LIMITS.maxToolCalls}).`,
      );
    const n = ++this.callSeq;
    this.startedCalls++;
    const parent = this.parent;
    if (!parent) return failWith("There is no chat to run this tool for.");
    const signal = this.inner.signal;
    await this.slots.acquire();
    const t0 = Date.now();
    try {
      if (signal.aborted) return;
      const result = await callTool(def, args, parent, n, signal);
      const text = JSON.stringify(result === undefined ? null : result);
      if (text.length > CODE_LIMITS.toolResultChars)
        throw new Error(
          `The result of ${name} is too large (${text.length} characters).`,
        );
      this.calls.push({ name, ok: true, ms: Date.now() - t0 });
      reply(`"ok":true,"value":${text}`);
    } catch (e) {
      this.calls.push({
        name,
        ok: false,
        ms: Date.now() - t0,
        error: errorText(e),
      });
      failWith(errorText(e));
    } finally {
      this.slots.release();
    }
  }
}
