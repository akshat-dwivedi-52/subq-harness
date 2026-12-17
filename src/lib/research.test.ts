import { describe, expect, test } from "bun:test";
import type { ResearchActivity } from "./protocol";
import {
  agentLabel,
  createResearchTracker,
  formatHelperAnswers,
  helperTopic,
  hostOf,
  KEEP,
  LEAD_ANSWERS_CHARS,
  RESEARCH_ON_CONTEXT,
  researchStats,
  resultAsText,
  shortUrl,
  withoutResearchHint,
} from "./research";

// Who made a call, as the SDK's hooks report it: the Research Agent by its own name, a helper by the name it was given when it was started.
const LEAD = {
  agentName: "research-agent",
  sessionId: "c-abc-sub-deep-research-aaaa1111",
};
const helper = (name: string) => ({
  agentName: name,
  sessionId: `c-abc-aaaa1111-sub-${name}-1234abcd`,
});

function tracked() {
  const rows: ResearchActivity[] = [];
  let t = 1000;
  const tracker = createResearchTracker(
    (a) => rows.push(a),
    () => (t += 250),
  );
  return { tracker, rows };
}
const search = (id: string, query: string) => ({
  id,
  name: "web_search",
  arguments: { query },
});
const read = (id: string, url: string) => ({
  id,
  name: "web_fetch",
  arguments: { url },
});
const spawn = (id: string, task: string, name = "researcher") => ({
  id,
  name: "subagents",
  arguments: { command: "spawn", name, task, tools: ["web_search"] },
});
const hits = (n: number) => ({
  query: "x",
  results: Array.from({ length: n }, (_, i) => ({
    title: `Title ${i}`,
    url: `https://e.test/${i}`,
    snippet: `About ${i}`,
  })),
});

describe("createResearchTracker", () => {
  test("a search is a row that starts running and ends with how many results it found, and what they were", () => {
    const { tracker, rows } = tracked();
    tracker.before(search("s1", "rust async runtime comparison"), LEAD);
    tracker.after(search("s1", "x"), { result: hits(3) }, LEAD);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "s1",
      kind: "search",
      by: "lead",
      label: "rust async runtime comparison",
      status: "running",
    });
    expect(rows[1]).toMatchObject({
      id: "s1",
      status: "done",
      detail: "3 results",
    });
    expect(rows[1]?.sources).toEqual([
      { title: "Title 0", url: "https://e.test/0", snippet: "About 0" },
      { title: "Title 1", url: "https://e.test/1", snippet: "About 1" },
      { title: "Title 2", url: "https://e.test/2", snippet: "About 2" },
    ]);
    expect(rows[1]?.ms).toBe(250);
    expect(rows[1]?.at).toBe(rows[0]?.at);
  });

  test("hits are kept short: at most ten, long parts cut, and a hit with neither a title nor an address is dropped", () => {
    const { tracker, rows } = tracked();
    tracker.before(search("s1", "q"), LEAD);
    const long = "x".repeat(900);
    tracker.after(
      search("s1", "q"),
      {
        result: {
          results: [
            ...hits(12).results,
            { snippet: "orphan" },
            { title: long, url: long, snippet: long },
          ],
        },
      },
      LEAD,
    );
    const sources = rows[1]?.sources ?? [];
    expect(sources).toHaveLength(10);
    tracker.before(search("s2", "q"), LEAD);
    tracker.after(
      search("s2", "q"),
      {
        result: {
          results: [
            { snippet: "orphan" },
            { title: long, url: long, snippet: long },
          ],
        },
      },
      LEAD,
    );
    const cut = rows.at(-1)?.sources ?? [];
    expect(cut).toHaveLength(1);
    expect(cut[0]?.title?.length).toBe(KEEP.title);
    expect(cut[0]?.url?.length).toBe(KEEP.url);
    expect(cut[0]?.snippet?.length).toBe(KEEP.snippet);
  });

  test("reading a page ends with the page's title and the start of its text; one result is '1 result'", () => {
    const { tracker, rows } = tracked();
    tracker.before(read("r1", "https://doc.rust-lang.org/book/"), LEAD);
    tracker.after(
      read("r1", ""),
      {
        result: {
          url: "https://doc.rust-lang.org/book/",
          title: "The Rust Book",
          text: "Rust is a language. ".repeat(200),
        },
      },
      LEAD,
    );
    tracker.before(search("s2", "q"), LEAD);
    tracker.after(search("s2", "q"), { result: hits(1) }, LEAD);
    expect(rows[1]).toMatchObject({
      kind: "read",
      status: "done",
      detail: "The Rust Book",
    });
    expect(rows[1]?.text?.startsWith("Rust is a language.")).toBe(true);
    expect(rows[1]?.text?.length).toBe(KEEP.excerpt);
    expect(rows[3]?.detail).toBe("1 result");
  });

  test("a failed call is an error row with the reason, kept in full for reading", () => {
    const { tracker, rows } = tracked();
    tracker.before(read("r1", "http://10.0.0.1/"), LEAD);
    tracker.after(
      read("r1", ""),
      {
        result: 'Refusing to fetch the private or internal host "10.0.0.1".',
        isError: true,
      },
      LEAD,
    );
    expect(rows[1]).toMatchObject({
      status: "error",
      detail: 'Refusing to fetch the private or internal host "10.0.0.1".',
      text: 'Refusing to fetch the private or internal host "10.0.0.1".',
    });
  });

  test("helpers are numbered in the order they were started, and a step carries the number of the helper that made it, found by the name it was given", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("p1", "compare the runtimes", "runtimes"), LEAD);
    tracker.before(spawn("p2", "benchmarks", "bench"), LEAD);
    // the second helper is the first to search: it is still Helper 2
    tracker.before(search("a", "tokio"), helper("bench"));
    tracker.before(search("b", "async-std"), helper("runtimes"));
    tracker.before(search("c", "smol"), helper("bench"));
    const by = Object.fromEntries(
      rows.filter((r) => r.kind === "search").map((r) => [r.id, r.by]),
    );
    expect(by).toEqual({
      a: "Sub Agent 2",
      b: "Sub Agent 1",
      c: "Sub Agent 2",
    });
    const started = rows.filter((r) => r.kind === "helper");
    // the whole assignment is kept for reading (without the date line every task starts with)
    expect(started[0]?.task).toBe("compare the runtimes");
    expect(started.map((h) => [h.label, h.by, h.worker])).toEqual([
      ["compare the runtimes", "lead", "Sub Agent 1"],
      ["benchmarks", "lead", "Sub Agent 2"],
    ]);
  });

  test("names match whatever the case or spacing; a step from a helper nobody started still gets a label of its own", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("p1", "x", "Ops Burden"), LEAD);
    tracker.before(search("a", "q"), helper("ops burden "));
    tracker.before(search("b", "q"), helper("stranger"));
    expect(rows.filter((r) => r.kind === "search").map((r) => r.by)).toEqual([
      "Sub Agent 1",
      "Sub Agent 2",
    ]);
  });

  test("a name can be claimed once per research: the second claim is refused, and a claimed name is the one the steps use", () => {
    const { tracker, rows } = tracked();
    expect(tracker.claimHelper("pricing")).toBe(true);
    expect(tracker.claimHelper("Pricing")).toBe(false);
    expect(tracker.claimHelper("ops")).toBe(true);
    tracker.before(spawn("p2", "second", "ops"), LEAD);
    expect(rows[0]?.worker).toBe("Sub Agent 2");
    tracker.reset();
    expect(tracker.claimHelper("pricing")).toBe(true);
  });

  test("the Research Agent's own calls are 'lead' even though its session id also contains -sub-", () => {
    const { tracker, rows } = tracked();
    tracker.before(search("x", "own search"), LEAD);
    tracker.before(search("y", "a helper's search"), helper("pricing"));
    expect(rows.map((r) => r.by)).toEqual(["lead", "Sub Agent 1"]);
  });

  test("a helper that failed is an error row; one that replied keeps its reply without the header", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("p1", "do it", "a"), LEAD);
    tracker.after(
      spawn("p1", "do it"),
      {
        result: { xml: "[worker a-9e89de12] failed: Tool execution timed out" },
      },
      LEAD,
    );
    tracker.before(spawn("p2", "do it too", "b"), LEAD);
    tracker.after(
      spawn("p2", "do it too"),
      {
        result: {
          xml: "[worker b-1a2b3c4d] replied:\n- finding one (https://e.test/1)\n- finding two",
        },
      },
      LEAD,
    );
    const ended = rows.filter((r) => r.status !== "running");
    expect(ended.map((r) => [r.id, r.status, r.detail])).toEqual([
      ["p1", "error", "Tool execution timed out"],
      ["p2", "done", undefined],
    ]);
    expect(ended[1]?.text).toBe(
      "- finding one (https://e.test/1)\n- finding two",
    );
    expect(ended[0]?.worker).toBe("Sub Agent 1");
  });

  test("a start the SDK refused (it answers 'Error: ...' as text) is an error row, not a helper that finished", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("p1", "do it", "a"), LEAD);
    tracker.after(
      spawn("p1", "do it"),
      { result: { xml: 'Error: spawn needs "name". Example: {}' } },
      LEAD,
    );
    expect(rows.at(-1)).toMatchObject({
      status: "error",
      detail: 'Error: spawn needs "name". Example: {}',
    });
  });

  test("any other tool a step calls is a row too (with its result); the Research Agent managing its helpers is not", () => {
    const { tracker, rows } = tracked();
    tracker.before(
      { id: "d", name: "get_datetime", arguments: {} },
      helper("a"),
    );
    tracker.after(
      { id: "d", name: "get_datetime", arguments: {} },
      { result: "Friday, December 11, 2026" },
      helper("a"),
    );
    for (const command of ["message", "close", "list"])
      tracker.before(
        {
          id: command,
          name: "subagents",
          arguments: { command, id: "a-1", task: "now" },
        },
        LEAD,
      );
    expect(
      rows.map((r) => [r.kind, r.label, r.status, r.detail, r.text]),
    ).toEqual([
      ["tool", "get_datetime", "running", undefined, undefined],
      [
        "tool",
        "get_datetime",
        "done",
        "Friday, December 11, 2026",
        "Friday, December 11, 2026",
      ],
    ]);
  });

  test("an end with no start still makes a sensible row, and an empty query makes none", () => {
    const { tracker, rows } = tracked();
    tracker.after(
      search("late", "late query"),
      { result: { results: [] } },
      LEAD,
    );
    tracker.before(search("blank", "   "), LEAD);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "late",
      status: "done",
      detail: "0 results",
      label: "late query",
    });
  });

  test("reset starts the helper numbering again and clears launched helpers", () => {
    const { tracker, rows } = tracked();
    tracker.before(spawn("p1", "do it", "one"), LEAD);
    tracker.after(
      spawn("p1", "do it", "one"),
      { result: { xml: "[worker one-1a2b3c4d] started in background" } },
      LEAD,
    );
    expect(tracker.unsettledHelpers()).toEqual(["one-1a2b3c4d"]);
    tracker.before(search("a2", "x"), helper("two"));
    tracker.reset();
    expect(tracker.unsettledHelpers()).toEqual([]);
    tracker.before(search("b", "y"), helper("three"));
    expect(rows.filter((r) => r.kind === "search").map((r) => r.by)).toEqual([
      "Sub Agent 2",
      "Sub Agent 1",
    ]);
  });
});

describe("the one-message hint", () => {
  test("what the SDK saved in front of the user's message is taken off, whatever follows", () => {
    const saved = `[Additional Context]\n${RESEARCH_ON_CONTEXT}\n\nCompare A and B.`;
    expect(withoutResearchHint(saved)).toBe("Compare A and B.");
    expect(
      withoutResearchHint(
        `[Additional Context]\n${RESEARCH_ON_CONTEXT}\n\n\n  two\nlines`,
      ),
    ).toBe("two\nlines");
  });

  test("a message that does not carry it, or only looks a little like it, is left exactly as it is", () => {
    expect(withoutResearchHint("Compare A and B.")).toBe("Compare A and B.");
    expect(
      withoutResearchHint(
        "[Additional Context]\nsomething the user typed themselves",
      ),
    ).toBe("[Additional Context]\nsomething the user typed themselves");
    expect(withoutResearchHint("")).toBe("");
  });
});

describe("helpers for showing it", () => {
  test("researchStats counts each kind, what is running and what failed", () => {
    const row = (
      kind: ResearchActivity["kind"],
      status: ResearchActivity["status"],
    ): ResearchActivity => ({
      id: Math.random().toString(),
      kind,
      by: "lead",
      label: "x",
      status,
      at: 0,
    });
    expect(
      researchStats([
        row("search", "done"),
        row("search", "running"),
        row("read", "error"),
        row("helper", "done"),
        row("helper", "done"),
      ]),
    ).toEqual({ searches: 2, pages: 1, helpers: 2, running: 1, failed: 1 });
    expect(researchStats([])).toEqual({
      searches: 0,
      pages: 0,
      helpers: 0,
      running: 0,
      failed: 0,
    });
  });

  test("addresses are shortened for a row and give their host for a source list", () => {
    expect(shortUrl("https://www.example.com/a/b/?utm=1#x")).toBe(
      "example.com/a/b",
    );
    expect(shortUrl("https://example.com/")).toBe("example.com");
    expect(shortUrl("not an address")).toBe("not an address");
    expect(hostOf("https://www.nature.com/articles/x")).toBe("nature.com");
    expect(hostOf("nope")).toBeUndefined();
  });

  test("a helper's row shows what it was asked, not the date line or the label the task starts with", () => {
    expect(
      helperTopic(
        "Today is Friday, December 11, 2026. Research the LICENSE AND GOVERNANCE of four databases.",
      ),
    ).toBe("Research the LICENSE AND GOVERNANCE of four databases.");
    expect(
      helperTopic(
        "Today is 11 December 2026. Sub-question: How stable is Bun?",
      ),
    ).toBe("How stable is Bun?");
    expect(helperTopic("  speed\nof   A ")).toBe("speed of A");
    // nothing but a date line: keep it rather than show an empty row
    expect(helperTopic("Today is Friday, December 11, 2026.")).toBe(
      "Today is Friday, December 11, 2026.",
    );
    expect(
      helperTopic("Today is a good day to compare things. Compare A and B."),
    ).toBe("Compare A and B.");
  });

  test("a result becomes text whatever shape it has", () => {
    expect(resultAsText("plain")).toBe("plain");
    expect(resultAsText({ xml: "from a helper" })).toBe("from a helper");
    expect(resultAsText({ a: 1 })).toBe('{"a":1}');
  });
});

describe("agentLabel", () => {
  test("a research saved before the rename ('Helper 2') reads as a sub agent too; anything else is left alone", () => {
    expect(agentLabel("Helper 2")).toBe("Sub Agent 2");
    expect(agentLabel("Helper 12")).toBe("Sub Agent 12");
    expect(agentLabel("Sub Agent 3")).toBe("Sub Agent 3");
    expect(agentLabel("Research Agent")).toBe("Research Agent");
    expect(agentLabel("the Helper 2 team")).toBe("the Helper 2 team");
  });
});

describe("what wait_for_helpers gives the lead", () => {
  test("every answer is in the text, in the order given, each under its helper's name and id", () => {
    const out = formatHelperAnswers([
      { id: "pricing-1a2b3c4d", text: "Plan A costs $5 [1]." },
      { id: "ops-burden-9e8d7c6b", text: "Needs a cluster [2]." },
    ]);
    expect(out.startsWith("Every helper has answered.")).toBe(true);
    expect(out).toContain(
      "### pricing (id: pricing-1a2b3c4d)\nPlan A costs $5 [1].",
    );
    expect(out).toContain(
      "### ops-burden (id: ops-burden-9e8d7c6b)\nNeeds a cluster [2].",
    );
    expect(out.indexOf("pricing")).toBeLessThan(out.indexOf("ops-burden"));
  });

  test("a helper that failed says so and gives its reason, not its (empty) text", () => {
    const out = formatHelperAnswers([
      { id: "one-1a2b3c4d", text: "partial", error: "Request timed out" },
    ]);
    expect(out).toContain(
      "### one (id: one-1a2b3c4d) FAILED\nRequest timed out",
    );
    expect(out).not.toContain("partial");
  });

  test("the SDK's '[worker id] replied:' header is dropped, and an empty answer is said to be empty", () => {
    const out = formatHelperAnswers([
      { id: "a-1a2b3c4d", text: "[worker a-1a2b3c4d] replied:\nthe facts" },
      { id: "b-1a2b3c4d", text: "   " },
    ]);
    expect(out).toContain("### a (id: a-1a2b3c4d)\nthe facts");
    expect(out).not.toContain("replied:");
    expect(out).toContain("### b (id: b-1a2b3c4d)\n(it gave no answer)");
  });

  test("the answers share one allowance: a runaway answer is cut to its share and says how much was cut, a normal one is whole", () => {
    // two helpers, an allowance of 100: 50 characters each
    const out = formatHelperAnswers(
      [
        { id: "big-1a2b3c4d", text: "x".repeat(60) },
        { id: "small-1a2b3c4d", text: "fine" },
      ],
      100,
    );
    expect(out).toContain("x".repeat(50));
    expect(out).not.toContain("x".repeat(51));
    expect(out).toContain("[10 characters cut]");
    expect(out).toContain("### small (id: small-1a2b3c4d)\nfine");
  });

  test("five answers of the size real helpers wrote (about 8k characters each, 40k in all: twice the SDK's default cap for a tool result) all arrive whole", () => {
    const answers = ["a", "b", "c", "d", "e"].map((c) => ({
      id: `${c}-1a2b3c4d`,
      text: `${c.toUpperCase()}${c.repeat(8100)}END`,
    }));
    const out = formatHelperAnswers(answers);
    expect(out.length).toBeGreaterThan(40_000);
    for (const c of ["a", "b", "c", "d", "e"])
      expect(out).toContain(`${c.toUpperCase()}${c.repeat(8100)}END`);
    expect(out).not.toContain("characters cut");
  });

  test("however many helpers and however long they write, the whole result stays within the allowance (plus a little for the headings)", () => {
    const answers = Array.from({ length: 8 }, (_, i) => ({
      id: `h${i}-1a2b3c4d`,
      text: "z".repeat(50_000),
    }));
    const out = formatHelperAnswers(answers);
    expect(out.length).toBeLessThan(LEAD_ANSWERS_CHARS + 1_500);
  });

  test("with no helper outstanding it still starts with the sentence the lead is told to wait for", () => {
    const out = formatHelperAnswers([]);
    expect(out.startsWith("Every helper has answered.")).toBe(true);
    expect(out).toContain("No helper was still outstanding");
  });
});
