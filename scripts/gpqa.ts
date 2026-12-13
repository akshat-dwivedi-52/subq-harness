// GPQA Diamond (198 graduate-level multiple-choice questions) through this app's own agent setup: how often does SubQ pick the right letter? Reported by the model's makers: 92.4%.
//
//   bun --env-file=.env scripts/gpqa.ts                       # all 198, one pass, the app's agent without tools
//   bun --env-file=.env scripts/gpqa.ts --limit 10            # a quick look at a random 10 (cheap)
//   bun --env-file=.env scripts/gpqa.ts --runs 3              # three passes, each with the options in a different order (averages out position bias)
//   bun --env-file=.env scripts/gpqa.ts --raw                 # the model with NO system prompt, to see what the app's own prompt does to the score
//   bun --env-file=.env scripts/gpqa.ts --tools               # the Main Agent with its tools (web search too: it could look answers up, so this is not the benchmark's protocol)
//   bun --env-file=.env scripts/gpqa.ts --out evals/results/x.jsonl   # an existing file is resumed: finished questions are skipped, failed ones retried
//
// Each answer is streamed (see `answer()`), and a line a minute says how many are in flight.
// Options: --file <csv> (default evals/data/gpqa_diamond.csv) --limit N --runs N --seed N --concurrency N (default 1: ONE question at a time, in order, and the next one starts only when the one before it is completely done, its retries included. More than 1 asks that many at once; SubQ allows 10 requests in progress at a time; more get a 429 and the SDK pauses every call for 5 s) --claim 92.4 --retries N --timeout MINUTES (default 30: the longest ONE model request may take. The SDK's own ceiling is 5 minutes, and a question that reasons longer than that fails on every retry)
//
// THE DATA IS NOT IN THIS REPOSITORY and must not be put in one: GPQA asks that its questions are not shown in plain text online (they would leak into training sets), so evals/ is
// ignored by git. Get gpqa_diamond.csv from https://huggingface.co/datasets/Idavidrein/gpqa (a free account, accept the terms, then download that one file) into evals/data/.
// What is written down per question is only its id, its domain, the letters and the numbers (tokens, time, cost): never the question, the options or the reply (except the last 200 characters
// of a reply that gave no readable answer, to see why). A temporary data folder is used, so the app's own chats are never touched.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ask,
  extractAnswer,
  loadQuestions,
  type Outcome,
  type Question,
  shuffled,
  summarize,
} from "../src/lib/gpqa";

interface Options {
  file: string;
  limit: number | undefined;
  runs: number;
  seed: number;
  concurrency: number;
  claim: number;
  retries: number;
  timeoutMin: number;
  mode: "harness" | "raw" | "tools";
  out: string;
}

function parseArgs(argv: string[]): Options {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const num = (name: string, fallback: number): number => {
    const v = value(name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0)
      throw new Error(`--${name} needs a number, got "${v}".`);
    return n;
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const mode = argv.includes("--raw")
    ? "raw"
    : argv.includes("--tools")
      ? "tools"
      : "harness";
  return {
    file: value("file") ?? "evals/data/gpqa_diamond.csv",
    limit: value("limit") === undefined ? undefined : num("limit", 0),
    runs: Math.max(1, Math.floor(num("runs", 1))),
    seed: num("seed", 1),
    concurrency: Math.max(1, Math.floor(num("concurrency", 1))),
    claim: num("claim", 92.4),
    retries: Math.floor(num("retries", 3)),
    timeoutMin: num("timeout", 30),
    mode,
    out: value("out") ?? `evals/results/gpqa-${mode}-${stamp}.jsonl`,
  };
}

const opts = parseArgs(process.argv.slice(2));

if (!existsSync(opts.file)) {
  console.error(`
The GPQA file is not there: ${opts.file}

GPQA Diamond is a gated dataset, so it has to come from you:
  1. make a free account at https://huggingface.co and open https://huggingface.co/datasets/Idavidrein/gpqa
  2. accept its terms ("Agree and access repository")
  3. download gpqa_diamond.csv (the "Files" tab) into evals/data/   (or: huggingface-cli download Idavidrein/gpqa gpqa_diamond.csv --repo-type dataset --local-dir evals/data)
  4. run this again

Keep it out of git (evals/ is already ignored): the dataset's authors ask that its questions are not published in plain text.
`);
  process.exit(2);
}

let questions: Question[];
try {
  questions = loadQuestions(readFileSync(opts.file, "utf8"));
} catch (err) {
  console.error(`Could not read ${opts.file}: ${(err as Error).message}`);
  process.exit(2);
}
// A partial run is a random sample (the file is grouped by field), the same sample for the same seed.
if (opts.limit !== undefined)
  questions = shuffled(questions, `sample:${opts.seed}`).slice(0, opts.limit);

const ownHome = process.env.SUBQ_HOME === undefined;
process.env.SUBQ_HOME ??= mkdtempSync(join(tmpdir(), "subq-gpqa-"));
// The app keeps at most 6 requests in flight (src/server/subq.ts). Here the line is as long as the questions in flight, but never past SubQ's own limit of 10 requests in progress at a time
// (a model with tools can start several requests per question, so it gets the full 10).
const SUBQ_LIMIT = 10;
process.env.SUBQ_MAX_REQUESTS = String(
  opts.mode === "tools" ? SUBQ_LIMIT : Math.min(opts.concurrency, SUBQ_LIMIT),
);
// The SDK cuts any single model request at 5 minutes; some questions reason for longer (the first full run lost 3 of 198 to it, on every retry).
process.env.SUBQ_REQUEST_TIMEOUT_MS = String(
  Math.max(1, Math.round(opts.timeoutMin * 60_000)),
);
const { Agent } = await import("agent-accelerator");
const { SUBQ_MODEL } = await import("../src/lib/model");
const { apiKey, createAgent, ensureSubq, runLimits } = await import(
  "../src/server/subq"
);
const { createChatAgent } = await import("../src/server/chat-agent");
if (!apiKey()) {
  console.error(
    "No SUBQ_API_KEY: run with  bun --env-file=.env scripts/gpqa.ts",
  );
  process.exit(2);
}

type RunnableAgent = ReturnType<typeof createAgent>;
function makeAgent(id: string): RunnableAgent {
  if (opts.mode === "tools") return createChatAgent(id).agent;
  if (opts.mode === "harness") return createAgent(id);
  // raw: the model alone, no system prompt and no tools
  ensureSubq();
  return new Agent({
    name: "gpqa-raw",
    model: SUBQ_MODEL,
    apiKey: apiKey(),
    sessionId: id,
    persist: {},
    maxTurns: 1,
    limits: runLimits(),
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Questions being asked right now, and the most there ever were at once.
let inFlight = 0;
let peak = 0;

// Every answer being read right now: when it began and when a word of it last arrived (the heartbeat below tells a slow answer from a stuck one).
const watching = new Set<{ since: number; last: number }>();

// Reads one answer as a STREAM, to its end. `agent.run()` is ONE request that stays silent until the whole answer exists: a 20,000-token reasoning (5 to 10 minutes) then runs into the SDK's
// 5-minute request ceiling or a connection the network drops (both seen), and the SDK's retry starts that answer over. A stream delivers words all along, so the only timer left is the SDK's idle one.
async function answer(agent: RunnableAgent, prompt: string) {
  const watch = { since: Date.now(), last: Date.now() };
  watching.add(watch);
  try {
    const stream = agent.stream(prompt);
    for await (const event of stream)
      if (event.type === "text_delta" || event.type === "thinking_delta")
        watch.last = Date.now();
    return await stream.result();
  } finally {
    watching.delete(watch);
  }
}

// One question, one fresh agent (nothing carries over from one question to the next), a few tries when the call itself fails.
async function attempt(q: Question, run: number): Promise<Outcome> {
  const { prompt, correct } = ask(q, run, opts.seed);
  const base = {
    id: q.id,
    run,
    domain: q.domain,
    subdomain: q.subdomain,
    correct,
  };
  let lastError = "";
  for (let n = 0; n <= opts.retries; n++) {
    if (n > 0) await sleep(2000 * 3 ** (n - 1));
    const started = Date.now();
    const agent = makeAgent(`gpqa-${Math.random().toString(36).slice(2, 10)}`);
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      const res = await answer(agent, prompt);
      const total = agent.usageReport().total;
      const picked = extractAnswer(res.text);
      return {
        ...base,
        ...(picked ? { picked } : {}),
        ok: picked === correct,
        ms: Date.now() - started,
        turns: total.turns,
        inputTokens: total.tokens.input,
        outputTokens: total.tokens.output,
        thinkingTokens: total.tokens.thinking,
        costUsd: total.cost.totalUsd,
        tries: n + 1,
        ...(res.finishReason ? { finish: res.finishReason } : {}),
        ...(picked ? {} : { tail: res.text.slice(-200) }),
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      inFlight--;
      agent.close();
    }
  }
  return {
    ...base,
    tries: opts.retries + 1,
    ok: false,
    ms: 0,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    costUsd: null,
    error: lastError.slice(0, 300),
  };
}

// What an earlier, interrupted run of the same file already did: finished questions are kept, failed ones are tried again.
mkdirSync(dirname(opts.out), { recursive: true });
const done = new Map<string, Outcome>();
if (existsSync(opts.out))
  for (const line of readFileSync(opts.out, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as Outcome;
      if (!o.error) done.set(`${o.id}#${o.run}`, o);
    } catch {
      // a half-written last line: that question is asked again
    }
  }

const wanted = questions.flatMap((q) =>
  Array.from({ length: opts.runs }, (_, run) => ({ q, run })),
);
const todo = wanted.filter(({ q, run }) => !done.has(`${q.id}#${run}`));
const outcomes: Outcome[] = wanted.flatMap(
  ({ q, run }) => done.get(`${q.id}#${run}`) ?? [],
);

const label = {
  harness: "the app's agent (its system prompt, no tools)",
  raw: "the model alone (no system prompt, no tools)",
  tools: "the Main Agent WITH its tools (web search included)",
}[opts.mode];
console.log(
  `GPQA Diamond · ${questions.length} questions × ${opts.runs} run${opts.runs > 1 ? "s" : ""} · ${label} · ${SUBQ_MODEL}`,
);
console.log(
  `request timeout ${opts.timeoutMin} min · results: ${opts.out}${done.size ? `  (${done.size} already done, ${todo.length} to go)` : ""}`,
);
if (opts.concurrency > SUBQ_LIMIT)
  console.log(
    `note: SubQ allows ${SUBQ_LIMIT} requests in progress at a time; asking for ${opts.concurrency} gets 429s, and each one pauses every call for 5 s, so this is slower than ${SUBQ_LIMIT}.`,
  );
if (opts.mode === "tools")
  console.log(
    "note: with tools the agent can search the web, so it may find the answers: this is not the benchmark's closed-book protocol.",
  );

const started = Date.now();
const minutes = (ms: number): string =>
  `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}s`;
// A line a minute, so a long wait never looks like a hang: how many answers are being written, the oldest one's age and the longest anyone has been silent.
setInterval(() => {
  if (watching.size === 0) return;
  const now = Date.now();
  const all = [...watching];
  console.log(
    `  ... ${all.length} in flight · oldest ${minutes(Math.max(...all.map((w) => now - w.since)))} · longest silent ${minutes(Math.max(...all.map((w) => now - w.last)))}`,
  );
}, 60_000).unref();
let finished = 0;
let queue = [...todo];
let stopping = false;
process.on("SIGINT", () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log(
    "\nstopping after the questions in flight (press Ctrl-C again to quit now)...",
  );
});

async function worker(): Promise<void> {
  for (;;) {
    if (stopping) return;
    const next = queue.shift();
    if (!next) return;
    const o = await attempt(next.q, next.run);
    appendFileSync(opts.out, `${JSON.stringify(o)}\n`);
    outcomes.push(o);
    finished++;
    const right = outcomes.filter((x) => x.ok).length;
    const state = o.error
      ? "FAIL"
      : o.picked
        ? o.ok
          ? "ok  "
          : "miss"
        : "none";
    console.log(
      `[${String(finished).padStart(3)}/${todo.length}] ${state}  ${o.domain.padEnd(10).slice(0, 10)}  ${(o.ms / 1000).toFixed(1).padStart(5)}s  ${String(o.outputTokens).padStart(6)} out   running ${((right / outcomes.length) * 100).toFixed(1)}% (${right}/${outcomes.length})${o.error ? `  ${o.error.slice(0, 80)}` : ""}`,
    );
  }
}
await Promise.all(
  Array.from(
    { length: Math.min(opts.concurrency, Math.max(1, todo.length)) },
    worker,
  ),
);
queue = [];

// ----------------------------------------------------------------------------------------------- the report
const s = summarize(outcomes);
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const wall = (Date.now() - started) / 1000;
console.log(`\n${"=".repeat(72)}`);
if (s.total === 0) console.log("Nothing was scored.");
else {
  console.log(
    `Accuracy   ${pct(s.accuracy)}   (${s.correct} of ${s.total})   95% interval ${pct(s.ci.low)} to ${pct(s.ci.high)}`,
  );
  const claim = opts.claim / 100;
  const inside = claim >= s.ci.low && claim <= s.ci.high;
  console.log(
    `Claimed    ${opts.claim.toFixed(1)}%   ${inside ? "inside" : claim > s.ci.high ? "ABOVE" : "BELOW"} that interval; this run is ${s.accuracy >= claim ? "+" : "-"}${Math.abs((s.accuracy - claim) * 100).toFixed(1)} points from it`,
  );
  if (questions.length !== 198)
    console.log(
      `           (${questions.length} questions, not the 198 of GPQA Diamond: the interval is wide, and this is not the benchmark)`,
    );
  console.log(
    `Unscored   ${s.noAnswer} replies had no readable "Answer: X" (counted wrong) · ${s.errors} calls failed (counted wrong)`,
  );
  console.log(
    `Parallel   up to ${peak} questions in flight at once (asked for ${opts.concurrency}) · ${s.retried} needed a retry`,
  );
  console.log("\nBy field");
  for (const [domain, d] of Object.entries(s.byDomain).sort((a, b) =>
    a[0].localeCompare(b[0]),
  ))
    console.log(
      `  ${domain.padEnd(12)} ${pct(d.accuracy).padStart(6)}   (${d.correct}/${d.total})`,
    );
  if (s.byRun.length > 1) {
    console.log("\nBy pass");
    for (const r of s.byRun)
      console.log(
        `  pass ${r.run + 1}       ${pct(r.accuracy).padStart(6)}   (${r.correct}/${r.total})`,
      );
  }
  console.log(
    `\nLetters it picked   A ${s.picked.A}   B ${s.picked.B}   C ${s.picked.C}   D ${s.picked.D}   (the right answer was spread evenly by the shuffle)`,
  );
  console.log(
    `Tokens     ${s.inputTokens.toLocaleString()} in · ${s.outputTokens.toLocaleString()} out (${s.thinkingTokens.toLocaleString()} of it thinking)`,
  );
  console.log(
    `Cost       ${s.costUsd === null ? "unknown (a call had no price)" : `$${s.costUsd.toFixed(s.costUsd < 1 ? 4 : 2)}`}`,
  );
  console.log(
    `Time       median ${(s.medianMs / 1000).toFixed(1)}s per question · p90 ${(s.p90Ms / 1000).toFixed(1)}s · ${wall.toFixed(0)}s wall for this session`,
  );
}
writeFileSync(
  `${opts.out.replace(/\.jsonl$/, "")}.summary.json`,
  `${JSON.stringify({ options: { ...opts, file: undefined }, summary: s }, null, 2)}\n`,
);
console.log(
  `\nsaved: ${opts.out} and ${opts.out.replace(/\.jsonl$/, "")}.summary.json`,
);
if (ownHome)
  rmSync(process.env.SUBQ_HOME as string, { recursive: true, force: true });
process.exit(stopping ? 130 : 0);
