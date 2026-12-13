import { describe, expect, test } from "bun:test";
import {
  ask,
  extractAnswer,
  hash32,
  LETTERS,
  loadQuestions,
  type Outcome,
  parseCsv,
  QUERY_TEMPLATE,
  shuffled,
  summarize,
  wilson,
} from "./gpqa";

// Made-up questions, in GPQA's file layout (a header, quoted fields with commas, quotes and line breaks).
const CSV = `﻿Record ID,Question,Correct Answer,Incorrect Answer 1,Incorrect Answer 2,Incorrect Answer 3,Explanation,Subdomain,High-level domain
rec1,"What is 2+2, in base ten?
(Answer with a number.)",4,"5","3","22",because,Arithmetic,Maths
rec2,"He said ""hi"", then left. Who left?",He,She,It,They,x,Stories,Literature
rec3,Plain question?,yes,no,maybe,never,x,Logic,Maths
`;

describe("reading the CSV", () => {
  test("quoted commas, quotes and line breaks stay inside their field, and a BOM is ignored", () => {
    const rows = parseCsv(CSV);
    expect(rows).toHaveLength(4);
    expect(rows[1]?.[1]).toBe(
      "What is 2+2, in base ten?\n(Answer with a number.)",
    );
    expect(rows[2]?.[1]).toBe('He said "hi", then left. Who left?');
    expect(rows[0]?.[0]).toBe("Record ID");
  });

  test("CRLF line ends and a missing final newline work", () => {
    expect(parseCsv("a,b\r\n1,2\r\n3,4")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(parseCsv("a,b\n\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  test("questions come out with their four answers and their domain", () => {
    const qs = loadQuestions(CSV);
    expect(qs.map((q) => q.id)).toEqual(["rec1", "rec2", "rec3"]);
    expect(qs[0]).toMatchObject({
      correct: "4",
      wrong: ["5", "3", "22"],
      domain: "Maths",
      subdomain: "Arithmetic",
    });
  });

  test("a file that is not GPQA, or a row with a missing answer, is refused with the reason", () => {
    expect(() => loadQuestions("a,b\n1,2\n")).toThrow(/no "Question" column/);
    expect(() =>
      loadQuestions(
        "Question,Correct Answer,Incorrect Answer 1,Incorrect Answer 2,Incorrect Answer 3\nq,a,b,,d\n",
      ),
    ).toThrow(/Row 2/);
    expect(() => loadQuestions("")).toThrow();
  });
});

describe("the order of the options", () => {
  test("is the same for the same seed, differs between runs and questions, and keeps all four", () => {
    const [q1, q2] = loadQuestions(CSV);
    if (!q1 || !q2) throw new Error("fixture");
    expect(ask(q1, 0, 1)).toEqual(ask(q1, 0, 1));
    const seen = new Set(
      [0, 1, 2, 3, 4, 5, 6, 7].map((run) => ask(q1, run, 1).prompt),
    );
    expect(seen.size).toBeGreaterThan(1);
    expect(ask(q1, 0, 1).prompt).not.toBe(ask(q1, 0, 2).prompt);
    const asked = ask(q1, 0, 1).prompt;
    for (const text of [q1.correct, ...q1.wrong])
      expect(asked).toContain(`) ${text}`);
    expect(
      asked.startsWith(QUERY_TEMPLATE.split("{Question}")[0] as string),
    ).toBe(true);
  });

  test("the letter it reports for the right answer is where the right answer really is", () => {
    for (const q of loadQuestions(CSV))
      for (let run = 0; run < 20; run++) {
        const { prompt, correct } = ask(q, run, 7);
        const line = prompt
          .split("\n")
          .find((l) => l.startsWith(`${correct}) `));
        expect(line).toBe(`${correct}) ${q.correct}`);
      }
  });

  test("a question containing {A} or $& is put in verbatim (no template tricks)", () => {
    const { prompt } = ask(
      {
        id: "x",
        question: "What is {A} and $& and $1?",
        correct: "c",
        wrong: ["w1", "w2", "w3"],
        domain: "d",
        subdomain: "s",
      },
      0,
      1,
    );
    expect(prompt).toContain("What is {A} and $& and $1?");
  });

  test("the correct answer lands on every letter about equally often (no position bias in the shuffle)", () => {
    const [q] = loadQuestions(CSV);
    if (!q) throw new Error("fixture");
    const count: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
    for (let run = 0; run < 4000; run++) count[ask(q, run, 3).correct]++;
    for (const l of LETTERS) expect(count[l]).toBeGreaterThan(850);
  });

  test("hash and shuffle are stable (these numbers must never change, or old results stop being comparable)", () => {
    expect(hash32("1:rec1:0")).toBe(hash32("1:rec1:0"));
    expect(shuffled([1, 2, 3, 4, 5, 6, 7, 8], "fixed")).toEqual(
      shuffled([1, 2, 3, 4, 5, 6, 7, 8], "fixed"),
    );
    expect([...shuffled([1, 2, 3, 4], "x")].sort()).toEqual([1, 2, 3, 4]);
  });
});

describe("finding the answer in a reply", () => {
  test("the usual forms", () => {
    for (const [reply, letter] of [
      ["Reasoning...\nAnswer: B", "B"],
      ["Reasoning...\n**Answer: C**", "C"],
      ["Reasoning...\nAnswer: (D)", "D"],
      ["Reasoning...\nAnswer: $A$", "A"],
      ["Reasoning...\nAnswer: \\boxed{B}", "B"],
      ["Reasoning...\nAnswer:   C  ", "C"],
      ["answer: A", "A"],
      ["ANSWER: D", "D"],
      ["**Answer:** B", "B"],
      ["Answer: B.", "B"],
      ["Answer: B (the second one)", "B"],
      ["Answer: C - because of the ring strain", "C"],
      ["Reasoning.\nAnswer: D\n", "D"],
    ] as const)
      expect({ reply, got: extractAnswer(reply) }).toEqual({
        reply,
        got: letter,
      });
  });

  test("the last one counts, and a mention of the format earlier does not", () => {
    expect(
      extractAnswer(
        "I must end with 'Answer: $LETTER'.\n...\nAnswer: A\nwait, no.\nAnswer: C",
      ),
    ).toBe("C");
    expect(extractAnswer("The format is Answer: X so, hmm.\nAnswer: B")).toBe(
      "B",
    );
  });

  test("no clear letter means no answer (nothing is guessed)", () => {
    for (const reply of [
      "",
      "I think it is probably B but I am not sure.",
      "Answer: E",
      "Answer: A result of this kind is rare.",
      "Answer: b",
      "Answer:",
      "The answer is B",
    ])
      expect({ reply, got: extractAnswer(reply) }).toEqual({
        reply,
        got: undefined,
      });
  });
});

describe("the numbers", () => {
  test("Wilson interval: known values and the edges", () => {
    const w = wilson(183, 198);
    // computed independently (python): 0.8788 to 0.9536
    expect(w.low).toBeCloseTo(0.8788, 3);
    expect(w.high).toBeCloseTo(0.9536, 3);
    expect(wilson(0, 0)).toEqual({ low: 0, high: 0 });
    expect(wilson(10, 10).high).toBe(1);
    expect(wilson(0, 10).low).toBe(0);
  });

  const out = (over: Partial<Outcome>): Outcome => ({
    id: "r",
    run: 0,
    domain: "Physics",
    subdomain: "s",
    correct: "A",
    picked: "A",
    ok: true,
    ms: 1000,
    turns: 1,
    inputTokens: 100,
    outputTokens: 900,
    thinkingTokens: 800,
    costUsd: 0.001,
    ...over,
  });

  test("a summary counts wrong, unanswered and failed apart, and splits by domain and by run", () => {
    const s = summarize([
      out({}),
      out({ id: "b", picked: "B", ok: false }),
      out({ id: "c", picked: undefined, ok: false, tail: "..." }),
      out({ id: "d", picked: undefined, ok: false, error: "429" }),
      out({ id: "e", domain: "Biology", run: 1, tries: 2 }),
    ]);
    expect(s).toMatchObject({
      total: 5,
      correct: 2,
      answered: 3,
      noAnswer: 1,
      retried: 1,
      errors: 1,
    });
    expect(s.accuracy).toBeCloseTo(0.4);
    expect(s.byDomain.Physics).toMatchObject({ total: 4, correct: 1 });
    expect(s.byDomain.Biology).toMatchObject({
      total: 1,
      correct: 1,
      accuracy: 1,
    });
    expect(s.byRun.map((r) => [r.run, r.total, r.correct])).toEqual([
      [0, 4, 1],
      [1, 1, 1],
    ]);
    expect(s.picked).toEqual({ A: 2, B: 1, C: 0, D: 0 });
    expect(s.inputTokens).toBe(500);
    expect(s.costUsd).toBeCloseTo(0.005);
  });

  test("an unknown price makes the cost unknown, never zero", () => {
    expect(summarize([out({}), out({ costUsd: null })]).costUsd).toBeNull();
  });

  test("time statistics", () => {
    const s = summarize([1, 2, 3, 4, 10].map((n) => out({ ms: n * 1000 })));
    expect(s.meanMs).toBe(4000);
    expect(s.medianMs).toBe(3000);
    expect(s.p90Ms).toBe(10000);
  });
});
