// The pure parts of the GPQA Diamond check (scripts/gpqa.ts runs it): reading the CSV, putting each question's four options in a fixed random order, the prompt, finding the letter the
// model chose, and the statistics. Nothing here talks to a model or to the disk, so it is all tested offline (gpqa.test.ts) with made-up questions, never with GPQA's own.

export type Letter = "A" | "B" | "C" | "D";
export const LETTERS: readonly Letter[] = ["A", "B", "C", "D"];

export interface Question {
  /** GPQA's "Record ID" (the row number when the file has none). */
  id: string;
  question: string;
  correct: string;
  wrong: [string, string, string];
  domain: string;
  subdomain: string;
}

/** RFC 4180: quoted fields may hold commas, doubled quotes and line breaks (GPQA's questions do). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i] as string;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const COLUMNS = {
  question: "Question",
  correct: "Correct Answer",
  wrong: ["Incorrect Answer 1", "Incorrect Answer 2", "Incorrect Answer 3"],
} as const;

/** The questions of a GPQA CSV. Throws, naming the column, when the file is not one. */
export function loadQuestions(csv: string): Question[] {
  const [header, ...rows] = parseCsv(csv);
  if (!header) throw new Error("The file is empty.");
  const col = (name: string): number =>
    header.findIndex((h) => h.trim() === name);
  const need = (name: string): number => {
    const at = col(name);
    if (at < 0)
      throw new Error(`The file has no "${name}" column: is it GPQA?`);
    return at;
  };
  const q = need(COLUMNS.question);
  const right = need(COLUMNS.correct);
  const wrong = COLUMNS.wrong.map(need);
  const idAt = col("Record ID");
  const domainAt = col("High-level domain");
  const subAt = col("Subdomain");
  return rows.map((r, n): Question => {
    const cell = (at: number): string => (r[at] ?? "").trim();
    const four = [cell(right), ...wrong.map(cell)];
    if (!cell(q) || four.some((x) => x === ""))
      throw new Error(
        `Row ${n + 2} is missing its question or one of its four answers.`,
      );
    return {
      id: (idAt >= 0 && cell(idAt)) || `row-${n + 2}`,
      question: cell(q),
      correct: four[0] as string,
      wrong: [four[1], four[2], four[3]] as [string, string, string],
      domain: (domainAt >= 0 && cell(domainAt)) || "(none)",
      subdomain: (subAt >= 0 && cell(subAt)) || "(none)",
    };
  });
}

// 32-bit FNV-1a of a string, and a small seeded generator: the same seed gives the same order, on every machine, forever.
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A shuffled copy (Fisher-Yates), the same for the same `seed`. */
export function shuffled<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const next = mulberry32(hash32(seed));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** The standard zero-shot chain-of-thought wording of OpenAI's simple-evals for GPQA. */
export const QUERY_TEMPLATE = `Answer the following multiple choice question. The last line of your response should be of the following format: 'Answer: $LETTER' (without quotes) where LETTER is one of ABCD. Think step by step before answering.

{Question}

A) {A}
B) {B}
C) {C}
D) {D}`;

export interface Asked {
  prompt: string;
  /** The letter the right answer got in this order. */
  correct: Letter;
}

/** The prompt for one question in the order that `seed`, the question and the run number give. */
export function ask(q: Question, run: number, seed: number | string): Asked {
  const options = shuffled(
    [
      { text: q.correct, right: true },
      ...q.wrong.map((text) => ({ text, right: false })),
    ],
    `${seed}:${q.id}:${run}`,
  );
  const correct = LETTERS[options.findIndex((o) => o.right)] as Letter;
  // one pass over the template: text that was put in is never searched again (a question may itself contain "{A}")
  const fill: Record<string, string> = {
    Question: q.question,
    A: options[0]?.text ?? "",
    B: options[1]?.text ?? "",
    C: options[2]?.text ?? "",
    D: options[3]?.text ?? "",
  };
  const prompt = QUERY_TEMPLATE.replace(
    /\{(Question|A|B|C|D)\}/g,
    (_, key: string) => fill[key] ?? "",
  );
  return { prompt, correct };
}

// "Answer: B", "**Answer: B**", "Answer: (B)", "Answer: $B$", "Answer: \boxed{B}". The LAST one counts (the model may mention the format while thinking). A letter that is the start
// of a word ("Answer: A result of...") does not count, and neither does a lowercase letter: no guessing, a reply with no clear answer is a wrong one.
// The letter must END the answer: the line ends, or punctuation, or a bracketed remark follows ("Answer: B", "Answer: B.", "Answer: B (the second one)").
const ANSWER =
  /answer\s*[:：]\s*\(?\$?\\?(?:boxed\{|text\{)?\(?([A-D])(?=[ \t]*(?:$|[.)\]}$,;:!]|\(|[-–—]))/gim;
export function extractAnswer(reply: string): Letter | undefined {
  const text = reply.replace(/[*_`]/g, "");
  let found: Letter | undefined;
  for (const m of text.matchAll(ANSWER)) {
    const letter = m[1] as string;
    // the pattern is case-insensitive for the word "answer", the letter itself must be a capital
    if (letter === letter.toUpperCase() && LETTERS.includes(letter as Letter))
      found = letter as Letter;
  }
  return found;
}

/** The Wilson score interval for k of n, as fractions (95% by default). */
export function wilson(
  k: number,
  n: number,
  z = 1.96,
): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 0 };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export interface Outcome {
  id: string;
  run: number;
  domain: string;
  subdomain: string;
  correct: Letter;
  /** What the model chose; missing when it gave no clear answer or the call failed. */
  picked?: Letter;
  ok: boolean;
  ms: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  /** Null when the price is unknown. */
  costUsd: number | null;
  finish?: string;
  /** Set when the call failed (after its retries). */
  error?: string;
  /** The end of the reply, kept only when no answer could be read from it. */
  tail?: string;
  /** How many tries it took (1 when the first call worked). */
  tries?: number;
}

export interface Summary {
  total: number;
  correct: number;
  /** Replies that had a clear answer letter. */
  answered: number;
  /** Replies with no clear letter (count as wrong). */
  noAnswer: number;
  /** Calls that failed (count as wrong). */
  errors: number;
  /** Questions that needed more than one try. */
  retried: number;
  accuracy: number;
  ci: { low: number; high: number };
  byDomain: Record<
    string,
    { total: number; correct: number; accuracy: number }
  >;
  /** Accuracy of each run (permutation) on its own, when there are several. */
  byRun: { run: number; total: number; correct: number; accuracy: number }[];
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  costUsd: number | null;
  meanMs: number;
  medianMs: number;
  p90Ms: number;
  /** How the letters the model picked spread (a model biased to one letter shows here). */
  picked: Record<Letter, number>;
}

const quantile = (sorted: number[], q: number): number =>
  sorted.length === 0
    ? 0
    : (sorted[
        Math.min(sorted.length - 1, Math.floor(q * sorted.length))
      ] as number);

export function summarize(outcomes: readonly Outcome[]): Summary {
  const total = outcomes.length;
  const correct = outcomes.filter((o) => o.ok).length;
  const byDomain: Summary["byDomain"] = {};
  const runs = new Map<number, { total: number; correct: number }>();
  const picked: Summary["picked"] = { A: 0, B: 0, C: 0, D: 0 };
  for (const o of outcomes) {
    const d = byDomain[o.domain] ?? { total: 0, correct: 0, accuracy: 0 };
    byDomain[o.domain] = d;
    d.total++;
    if (o.ok) d.correct++;
    const r = runs.get(o.run) ?? { total: 0, correct: 0 };
    r.total++;
    if (o.ok) r.correct++;
    runs.set(o.run, r);
    if (o.picked) picked[o.picked]++;
  }
  for (const d of Object.values(byDomain))
    d.accuracy = d.total ? d.correct / d.total : 0;
  const ms = outcomes.map((o) => o.ms).sort((a, b) => a - b);
  const priced = outcomes.every((o) => o.costUsd !== null);
  return {
    total,
    correct,
    answered: outcomes.filter((o) => o.picked !== undefined).length,
    noAnswer: outcomes.filter((o) => o.picked === undefined && !o.error).length,
    errors: outcomes.filter((o) => o.error !== undefined).length,
    retried: outcomes.filter((o) => (o.tries ?? 1) > 1).length,
    accuracy: total ? correct / total : 0,
    ci: wilson(correct, total),
    byDomain,
    byRun: [...runs.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([run, r]) => ({
        run,
        ...r,
        accuracy: r.total ? r.correct / r.total : 0,
      })),
    inputTokens: outcomes.reduce((a, o) => a + o.inputTokens, 0),
    outputTokens: outcomes.reduce((a, o) => a + o.outputTokens, 0),
    thinkingTokens: outcomes.reduce((a, o) => a + o.thinkingTokens, 0),
    costUsd: priced ? outcomes.reduce((a, o) => a + (o.costUsd ?? 0), 0) : null,
    meanMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0,
    medianMs: quantile(ms, 0.5),
    p90Ms: quantile(ms, 0.9),
    picked,
  };
}
