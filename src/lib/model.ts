// The one model this app talks to, and its prices. Plain constants with no server imports, so the browser (model panel, context meter) and the server (cost math) read the same values.
import rawPrices from "../../model-prices.json";

/**
 * The model. Hard-coded on purpose: there is only one, and a stray MODEL variable in the environment must never change what the app talks to.
 * SubQ has no first-class provider in Agent Accelerator, so `subq/` is a custom OpenAI-compatible prefix: its key is `SUBQ_API_KEY` (read from `.env`) and its address is SUBQ_BASE_URL.
 */
export const SUBQ_MODEL = "subq/subq-savant-1.4";
export const SUBQ_BASE_URL = "https://api.subq.ai/v1/";
export const SUBQ_LABEL = "SubQ Savant 1.4";

/** Prices are US dollars per 1 MILLION tokens (never per context window), as the SDK takes them. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Left out: the SDK bills cache reads at the input price. Write 0 for "free". */
  cacheRead?: number;
  cacheWrite?: number;
  /** Whole tokens. Left out: the context meter shows no size instead of a guessed one. */
  contextWindow?: number;
}

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "contextWindow"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// A price: a finite number of dollars per 1M tokens, 0 or more (0 is a real price: free).
function price(id: string, field: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error(
      `model-prices.json: "${id}": ${field} must be a number of US dollars per 1M tokens, 0 or more (got ${JSON.stringify(value)}).`,
    );
  return value;
}

/**
 * Checks the contents of model-prices.json and returns one entry per model. Throws an Error naming the entry and field of the first mistake:
 * a typo such as `cachRead` must never mean "no cache price" (the SDK would then bill cache reads at the full input price).
 */
export function parseModelPrices(raw: unknown): Record<string, ModelPrice> {
  if (!isRecord(raw))
    throw new Error(
      'model-prices.json must be a JSON object like { "provider/model": { "input": 0.1, "output": 0.5 } }.',
    );
  const out: Record<string, ModelPrice> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const slash = id.indexOf("/");
    if (slash < 1 || slash === id.length - 1 || /\s/.test(id))
      throw new Error(
        `model-prices.json: "${id}" must be written as provider/model.`,
      );
    if (!isRecord(entry))
      throw new Error(
        `model-prices.json: "${id}": expected an object like { "input": 0.1, "output": 0.5 }.`,
      );
    for (const name of Object.keys(entry))
      if (!FIELDS.includes(name))
        throw new Error(
          `model-prices.json: "${id}": unknown field "${name}" (use ${FIELDS.join(", ")}).`,
        );
    if (entry.input === undefined || entry.output === undefined)
      throw new Error(
        `model-prices.json: "${id}": input and output are required.`,
      );
    const parsed: ModelPrice = {
      input: price(id, "input", entry.input),
      output: price(id, "output", entry.output),
    };
    if (entry.cacheRead !== undefined)
      parsed.cacheRead = price(id, "cacheRead", entry.cacheRead);
    if (entry.cacheWrite !== undefined)
      parsed.cacheWrite = price(id, "cacheWrite", entry.cacheWrite);
    if (entry.contextWindow !== undefined) {
      const window = entry.contextWindow;
      if (typeof window !== "number" || !Number.isInteger(window) || window < 0)
        throw new Error(
          `model-prices.json: "${id}": contextWindow must be a whole number of tokens (got ${JSON.stringify(window)}).`,
        );
      parsed.contextWindow = window;
    }
    out[id] = parsed;
  }
  return out;
}

const PRICES = parseModelPrices(rawPrices);

/** The prices of SUBQ_MODEL, from model-prices.json (the app refuses to start without them: an unpriced model would show "cost unknown" for every reply). */
export const SUBQ_PRICE: ModelPrice = (() => {
  const entry = PRICES[SUBQ_MODEL];
  if (!entry)
    throw new Error(`model-prices.json has no entry for "${SUBQ_MODEL}".`);
  return entry;
})();

/** The context window in tokens, or null when model-prices.json does not say (0 counts as "not known"). */
export const SUBQ_CONTEXT_WINDOW: number | null =
  SUBQ_PRICE.contextWindow || null;
