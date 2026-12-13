// Everything that connects this app to SubQ through Agent Accelerator. Server only: it reads the API key from the environment.
import path from "node:path";
import {
  Agent,
  type AgentConfig,
  createGenericModelSpec,
  registerModel,
  setConfigs,
  setHome,
  type ToolDefinition,
  telemetryBus,
} from "agent-accelerator";
import {
  SUBQ_BASE_URL,
  SUBQ_CONTEXT_WINDOW,
  SUBQ_MODEL,
  SUBQ_PRICE,
} from "@/lib/model";
import { MAIN_AGENT_NAME } from "@/lib/subagents";
import { sdkPrompts } from "./sdk-prompts";

/**
 * The stable system prompt. Never put the date, the user's name or anything else that changes per request in here: a changing prompt start defeats the provider's prompt cache.
 * Keep it short and put guidance about a tool in that tool's own description (see `APP_NOTES` in schedule.ts): SubQ returns a reply's reasoning ENCRYPTED for some prompts
 * and as readable words for others, decided by the exact prompt text in a way nothing in a request controls. A scheduling paragraph here made every scheduling request come back
 * encrypted (12 of 12); the same guidance in the tool's manual came back readable (0 of 10). After ANY change to this text or to a tool description, run `scripts/reasoning-rate.ts`.
 */
const INSTRUCTIONS = `You are SubQ, the Main Agent of SubQ Harness, a workspace for long-context, agentic work. You are the one the user talks to.
Be direct and accurate. Use Markdown when it helps (lists, tables, fenced code blocks with a language tag) and plain sentences when it does not.
Ask a short clarifying question only when you cannot make progress without the answer. If you are not sure of something, say so instead of guessing.`;

/** Bounds on one run. Nothing is limited by default in the SDK, so a runaway loop would be unbounded: these are the guard rails, raise them on purpose. */
const RUN_LIMITS = {
  /** Model calls in one reply (more than one when it uses tools). 0 = no limit (the SDK reads 0 as Infinity; sub agents inherit it). The deadline and the spending cap below still end a runaway loop. */
  maxTurns: 0,
  /** Wall-clock time of one reply. */
  deadlineMs: 15 * 60_000,
  /** Spending of one reply, helpers included. At SubQ's prices that is more than 40 million input tokens. */
  maxCostUsd: 5,
} as const;

/** The key from `.env` (Next loads it into the server's environment). Never sent to the browser. */
export function apiKey(): string | undefined {
  return process.env.SUBQ_API_KEY?.trim() || undefined;
}

/**
 * The one folder everything is saved in: the SDK's conversations, the scheduled actions with their results, and this app's chat index. It is in .gitignore.
 * `SUBQ_HOME` in the environment moves it (to try the app on a copy of nothing, or to keep the data on another disk).
 */
export const HOME_DIR =
  process.env.SUBQ_HOME?.trim() || path.join(process.cwd(), ".agent-accel");

// Each route handler can get its own copy of this module (and of the SDK), so these flags are per copy on purpose.
let homeSet = false;

/**
 * The limits of one run. By default only the guard rails above; the SDK then also cuts ANY single model request at 5 minutes, and a long reasoning
 * answer is one request (3 of GPQA's 198 questions never finished for that reason, and a retry reasons just as long). `SUBQ_REQUEST_TIMEOUT_MS`
 * (1 second to 2 hours) raises that ceiling, and the run's deadline with it. The app does not set it; the benchmark script does.
 */
export function runLimits(
  env: Record<string, string | undefined> = process.env,
): { deadlineMs: number; requestTimeoutMs?: number } {
  const n = Number(env.SUBQ_REQUEST_TIMEOUT_MS);
  if (!Number.isInteger(n) || n < 1000)
    return { deadlineMs: RUN_LIMITS.deadlineMs };
  const requestTimeoutMs = Math.min(n, 2 * 3_600_000);
  return {
    requestTimeoutMs,
    deadlineMs: Math.max(RUN_LIMITS.deadlineMs, 2 * requestTimeoutMs),
  };
}

/** How many requests this process may have in flight at once: 6, or `SUBQ_MAX_REQUESTS` (a whole number from 1 to 64). */
export function maxRequests(
  env: Record<string, string | undefined> = process.env,
): number {
  const n = Number(env.SUBQ_MAX_REQUESTS);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 64) : 6;
}

/**
 * Tells the SDK about SubQ: where it lives and what it costs. Safe to call again and again; every agent creation does.
 * The SDK keeps both in memory only, so they must be set in every process that creates agents.
 */
export function ensureSubq(): void {
  if (!homeSet) {
    homeSet = true;
    // Saved conversations and scheduled actions live in one folder, next to the app.
    setHome(HOME_DIR);
    telemetryBus.onEvent((event) => {
      if (event.level === "warn" || event.level === "error")
        console[event.level](`[subq] ${event.code}: ${event.message}`);
    });
  }
  setConfigs({
    values: {
      base_urls: { subq: SUBQ_BASE_URL },
      // The catalog lists Google, OpenAI, Anthropic and OpenRouter models. This app uses none of them, so skip the download.
      catalog_refresh: "off",
      // By default the SDK sends `x-session-id` (and `x-client-request-id`) to a custom service for cache affinity. A request that carries `x-session-id` came back with its
      // reasoning ENCRYPTED (an opaque `rt1.0.` token instead of words) in roughly 4 of 10 replies, at random; without it, SubQ still encrypts for some exact prompts (see the note
      // on INSTRUCTIONS) but never at random. Prompt-cache hits were the same with and without the header, so nothing is lost. src/lib/reasoning.ts hides such a token whenever it appears.
      compat: { no_session_headers: true },
      // SubQ refuses a model's requests beyond a number at once ("Concurrent requests limit exceeded", seen at 12). A research runs several helpers at the same time, so the SDK keeps a
      // line: at most this many requests in flight in this process, the rest wait their turn instead of failing. `SUBQ_MAX_REQUESTS` raises or lowers it (the GPQA check does).
      concurrency: { max_requests: maxRequests() },
    },
  });
  // Prices are US dollars per 1M tokens. `contextWindow` only sizes the context meter, it never enters the cost.
  const slash = SUBQ_MODEL.indexOf("/");
  const id = SUBQ_MODEL.slice(slash + 1);
  registerModel({
    ...createGenericModelSpec(SUBQ_MODEL.slice(0, slash), SUBQ_MODEL),
    id,
    name: id,
    contextWindow: SUBQ_CONTEXT_WINDOW ?? 0,
    // The SDK's generic spec says "text only" and refuses an image before the network. SubQ Savant reads images (checked against the live endpoint), so say so.
    modalities: { input: ["text", "image"], output: ["text"] },
    pricing: {
      inputPerMillion: SUBQ_PRICE.input,
      outputPerMillion: SUBQ_PRICE.output,
      ...(SUBQ_PRICE.cacheRead === undefined
        ? {}
        : { cacheReadPerMillion: SUBQ_PRICE.cacheRead }),
      ...(SUBQ_PRICE.cacheWrite === undefined
        ? {}
        : { cacheWritePerMillion: SUBQ_PRICE.cacheWrite }),
    },
  });
}

/**
 * One agent per conversation: its history, its spending totals and its saved session (`.agent-accel/sessions/<id>`) belong together.
 * `tools` are what this agent may call (the scheduling tools, from schedule.ts; passed in because that file needs this one).
 */
export function createAgent(
  sessionId: string,
  tools: Record<string, ToolDefinition> = {},
  // Sub-agents it may start itself (its own helpers, from helpers.ts): the settings that switch them on, with their limits, hook and manual.
  helpers: Pick<AgentConfig, "dynamicSubagents" | "hooks" | "prompts"> = {},
): Agent {
  ensureSubq();
  const key = apiKey();
  return new Agent({
    name: MAIN_AGENT_NAME,
    model: SUBQ_MODEL,
    ...(key ? { apiKey: key } : {}),
    instructions: INSTRUCTIONS,
    // The SDK's own prompts, read from its files: inside Next's bundle its built-in copies are wrong (see sdk-prompts.ts).
    prompts: sdkPrompts(),
    tools,
    sessionId,
    persist: {},
    maxTurns: RUN_LIMITS.maxTurns,
    limits: runLimits(),
    budget: { maxCostUsd: RUN_LIMITS.maxCostUsd },
    // `thinking` is left out: for an OpenAI-compatible service the SDK would drop it with a warning on every call.
    ...helpers,
  });
}

export { RUN_LIMITS };
