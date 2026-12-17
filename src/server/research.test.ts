import {
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { Agent, fauxProvider, setConfigs, tool } from "agent-accelerator";
import { z } from "zod";
import type { ResearchActivity } from "@/lib/protocol";
import { RESEARCH_TOOL } from "@/lib/research";
import { HELPER_LIMITS, LEAD_LIMITS } from "@/lib/research-budget";
import { launchedWorker } from "@/lib/subagents";
import {
  createResearch,
  DEEP_RESEARCH_DESCRIPTION,
  RESEARCH_LIMITS,
  RESEARCH_PROMPT,
  researchInstructions,
  researchReady,
} from "./research";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

const saved = process.env.TINYFISH_API_KEY;
afterEach(() => {
  if (saved === undefined) delete process.env.TINYFISH_API_KEY;
  else process.env.TINYFISH_API_KEY = saved;
});

// A scripted model for everyone: it decides from WHO is asking (a marker in the system prompt) and from what it has already been told.
function script(leadSaw: string[] = [], helperText = "") {
  return fauxProvider(
    [
      (req) => {
        const sys = String(req.body.messages?.[0]?.content ?? "");
        const hasResult = req.body.messages.some(
          (m: { role: string }) => m.role === "tool",
        );
        // the lead waits for its helpers before it writes (they run in the background)
        if (
          sys.includes("ROLE:LEAD") &&
          hasResult &&
          !req.body.messages.some((x: { content?: unknown }) =>
            String(x.content ?? "").includes("Every helper has answered"),
          )
        )
          return { toolCalls: [{ name: "wait_for_helpers", arguments: {} }] };
        if (sys.includes("ROLE:MAIN"))
          return hasResult
            ? "The report says it is faster [1]."
            : {
                toolCalls: [
                  {
                    name: RESEARCH_TOOL,
                    arguments: {
                      task: "Compare A and B on speed, 2024 onward, for a short report.",
                    },
                  },
                ],
              };
        if (sys.includes("ROLE:LEAD")) {
          if (hasResult) {
            // what the lead is holding when it writes: the tool results it has been given
            leadSaw.push(
              req.body.messages
                .filter((m: { role: string }) => m.role === "tool")
                .map((m: { content?: unknown }) => String(m.content ?? ""))
                .join("\n---\n"),
            );
            return "## Summary\nA is faster [1].\n## Sources\n[1] Bench - https://bench.test";
          }
          return {
            toolCalls: [
              {
                name: "subagents",
                arguments: {
                  command: "spawn",
                  name: "speed-a",
                  task: "speed of A",
                  instructions: "ROLE:WORKER",
                  tools: ["web_search", "web_fetch"],
                },
              },
              {
                name: "subagents",
                arguments: {
                  command: "spawn",
                  name: "speed-b",
                  task: "speed of B",
                  instructions: "ROLE:WORKER",
                  tools: ["web_search", "web_fetch"],
                },
              },
            ],
          };
        }
        // a helper: search, then say what it found
        if (hasResult)
          return `found it for ${String(req.lastUserText).slice(-1)}: https://bench.test${helperText}`;
        return {
          toolCalls: [
            {
              name: "web_search",
              arguments: {
                query: `speed ${String(req.lastUserText).slice(-1)}`,
              },
            },
          ],
        };
      },
    ],
    { repeatLast: true } as never,
  );
}

// The web tools of the test: a search that takes a moment (so parallel helpers overlap) and a page read.
function fakeWeb(log: string[]) {
  return {
    web_search: tool({
      name: "web_search",
      description: "search",
      input: z.object({ query: z.string() }),
      execute: async ({ query }) => {
        log.push(`start ${query}`);
        await Bun.sleep(120);
        log.push(`end ${query}`);
        return {
          query,
          results: [
            { title: "Bench", url: "https://bench.test" },
            { title: "Other", url: "https://other.test" },
          ],
        };
      },
    }),
    web_fetch: tool({
      name: "web_fetch",
      description: "read",
      input: z.object({ url: z.string() }),
      execute: async ({ url }) => ({
        url,
        title: "Bench",
        text: "x",
        totalChars: 1,
        truncated: false,
      }),
    }),
  };
}

function build(options: { helperText?: string; sessionId?: string } = {}) {
  const leadSaw: string[] = [];
  const faux = script(leadSaw, options.helperText);
  const activities: ResearchActivity[] = [];
  const log: string[] = [];
  const research = createResearch({
    onActivity: (a) => activities.push(a),
    tools: fakeWeb(log),
    model: faux.config.model,
    agent: { ...faux.config, instructions: "ROLE:LEAD" },
  });
  if (!research) throw new Error("no research");
  const main = new Agent({
    ...faux.config,
    name: "subq",
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    instructions: "ROLE:MAIN",
    tools: { "deep-research": research.tool },
  });
  research.attach(main);
  return { main, research, activities, log, leadSaw };
}

describe("the Research Agent as the Main Agent's tool", () => {
  test("the tool the Main Agent sees is named as the page expects, and its description is the briefing guide", () => {
    const { main } = build();
    expect(Object.keys(main.tools)).toContain(RESEARCH_TOOL);
    expect(main.tools[RESEARCH_TOOL]?.description).toBe(
      DEEP_RESEARCH_DESCRIPTION,
    );
  });

  test("a research runs end to end: the Main Agent calls it, the lead starts two helpers, the report comes back and the Main Agent answers from it", async () => {
    const { main } = build();
    const stream = main.stream("research A versus B");
    const results: unknown[] = [];
    for await (const event of stream)
      if (event.type === "tool_end")
        for (const r of event.toolResults ?? []) results.push(r.result);
    const res = await stream.result();
    expect(res.text).toBe("The report says it is faster [1].");
    // the call returns at once with the launch line: the Main Agent is free while the research runs
    const worker = launchedWorker(results[0]);
    expect(worker).toBeDefined();
    // and the report is what the worker answers when it settles
    const report = await main.workers.wait(worker ?? "");
    expect(report.text).toContain("## Summary");
    expect(report.text).toContain("https://bench.test");
  });

  test("the lead is GIVEN the helpers' answers by wait_for_helpers: they are in its tool result, each under its helper's name and id, not left to the SDK to put in the conversation", async () => {
    const { main, leadSaw } = build();
    await main.run("go");
    await main.workers.waitAll();
    // the lead wrote exactly once, holding the tool results it had been given
    expect(leadSaw).toHaveLength(1);
    const seen = leadSaw[0] ?? "";
    expect(seen).toContain("Every helper has answered.");
    expect(seen).toMatch(/### speed-a \(id: speed-a-[0-9a-f]{8}\)/);
    expect(seen).toMatch(/### speed-b \(id: speed-b-[0-9a-f]{8}\)/);
    // and each answer is its OWN (the two helpers were asked different things)
    expect(seen).toContain("found it for A: https://bench.test");
    expect(seen).toContain("found it for B: https://bench.test");
    expect(seen.indexOf("speed-a")).toBeLessThan(seen.indexOf("speed-b"));
  });

  test("the lead is found by wait_for_helpers in a REAL chat: a chat id is 'c-' and a UUID (38 characters), so the lead's own session id is one the SDK has to cut to 64", async () => {
    const { main, leadSaw } = build({
      sessionId: "c-e0284757-f449-43af-9ed2-0b46bb81ed54",
    });
    await main.run("go");
    await main.workers.waitAll();
    const seen = leadSaw[0] ?? "";
    expect(seen).not.toContain("could not be waited for");
    expect(seen).toContain("### speed-a");
    expect(seen).toContain("found it for A: https://bench.test");
  });

  test("answers bigger than the SDK's default cap for a tool result (20,000 characters) still reach the lead whole: it is not left to find out what the cut-off helpers found", async () => {
    // two helpers of 12,000 characters each: 24,000 in all, over the default cap
    const { main, leadSaw } = build({
      helperText: `\n${"y".repeat(12_000)}\nTHE-END`,
    });
    await main.run("go");
    await main.workers.waitAll();
    const seen = leadSaw[0] ?? "";
    expect(seen.length).toBeGreaterThan(24_000);
    expect(seen).not.toContain("[Truncated:");
    // the end of the LAST helper's answer is there: nothing after the first 20,000 characters was lost
    expect(seen.match(/THE-END/g)).toHaveLength(2);
  });

  test("the research runs in the background: the Main Agent's run is over while the research still works, and a second research is refused until the first is done", async () => {
    const { main, research, log } = build();
    await main.run("go");
    // the Main Agent has answered, and the research is still at work (its helpers have not finished searching)
    expect(main.workers.list().some((w) => w.busy)).toBe(true);
    expect(log.filter((l) => l.startsWith("end")).length).toBeLessThan(2);
    const refusal = await research.tool.execute(
      { task: "another" },
      {} as never,
    );
    expect(String(refusal)).toContain("already running");
    await main.workers.waitAll();
    expect(main.workers.list().some((w) => w.busy)).toBe(false);
  });

  test("the helpers run IN PARALLEL: both searches start before either finishes", async () => {
    const { main, log } = build();
    await main.run("go");
    await main.workers.waitAll(); // the research runs in the background: its report comes later
    const starts = log.filter((l) => l.startsWith("start")).length;
    const firstEnd = log.findIndex((l) => l.startsWith("end"));
    expect(starts).toBe(2);
    expect(firstEnd).toBe(2); // start, start, end, end
  });

  test("the hooks report every step: two helpers started, each with its own search, numbered by first appearance", async () => {
    const { main, activities } = build();
    await main.run("go");
    await main.workers.waitAll(); // the research runs in the background: its report comes later
    const finished = activities.filter((a) => a.status !== "running");
    const helpers = finished.filter((a) => a.kind === "helper");
    expect(helpers.map((h) => h.label).sort()).toEqual([
      "speed of A",
      "speed of B",
    ]);
    expect(helpers.every((h) => h.by === "lead" && h.status === "done")).toBe(
      true,
    );
    const searches = finished.filter((a) => a.kind === "search");
    expect(searches).toHaveLength(2);
    expect(new Set(searches.map((s) => s.by))).toEqual(
      new Set(["Sub Agent 1", "Sub Agent 2"]),
    );
    expect(searches.every((s) => s.detail === "2 results")).toBe(true);
    // each step announced itself running before it finished, under the same id
    for (const done of finished)
      expect(
        activities.some((a) => a.id === done.id && a.status === "running"),
      ).toBe(true);
  });

  test("the budget is enforced inside a real research: a helper that will not stop searching is blocked after its allowance, and the blocked calls make no rows", async () => {
    const faux = fauxProvider(
      [
        (req) => {
          const sys = String(req.body.messages?.[0]?.content ?? "");
          const calls = req.body.messages.filter(
            (m: { role: string }) => m.role === "tool",
          ).length;
          if (sys.includes("ROLE:MAIN"))
            return calls > 0
              ? "done"
              : {
                  toolCalls: [
                    { name: RESEARCH_TOOL, arguments: { task: "t" } },
                  ],
                };
          if (sys.includes("ROLE:LEAD"))
            return calls > 0
              ? "REPORT"
              : {
                  toolCalls: [
                    {
                      name: "subagents",
                      arguments: {
                        command: "spawn",
                        name: "researcher",
                        task: "t",
                        instructions: "ROLE:WORKER",
                        tools: ["web_search"],
                      },
                    },
                  ],
                };
          // a helper that never stops: it searches again after every result, up to 30 times, then finally answers
          return calls >= 30
            ? "gave up"
            : {
                toolCalls: [
                  {
                    name: "web_search",
                    arguments: { query: `again ${calls}` },
                  },
                ],
              };
        },
      ],
      { repeatLast: true } as never,
    );
    const activities: ResearchActivity[] = [];
    let executed = 0;
    const web_search = tool({
      name: "web_search",
      description: "s",
      input: z.object({ query: z.string() }),
      execute: async ({ query }) => {
        executed++;
        return { query, results: [] };
      },
    });
    const research = createResearch({
      onActivity: (a) => activities.push(a),
      tools: { web_search },
      model: faux.config.model,
      agent: { ...faux.config, instructions: "ROLE:LEAD" },
    });
    if (!research) throw new Error("no research");
    const main = new Agent({
      ...faux.config,
      instructions: "ROLE:MAIN",
      tools: { "deep-research": research.tool },
    });
    research.attach(main);
    await main.run("go");
    await main.workers.waitAll(); // the research runs in the background: its report comes later
    expect(executed).toBe(HELPER_LIMITS.search); // the 9th and later never ran
    expect(
      activities.filter((a) => a.kind === "search" && a.status === "running"),
    ).toHaveLength(HELPER_LIMITS.search);
  });

  test("two helpers with the same name are not allowed: the second start is refused with a way out, and the Research Agent recovers by starting it again under another name", async () => {
    let refusal = "";
    const faux = fauxProvider(
      [
        (req) => {
          const sys = String(req.body.messages?.[0]?.content ?? "");
          const results = req.body.messages.filter(
            (m: { role: string }) => m.role === "tool",
          );
          if (sys.includes("ROLE:MAIN"))
            return results.length > 0
              ? "done"
              : {
                  toolCalls: [
                    { name: RESEARCH_TOOL, arguments: { task: "t" } },
                  ],
                };
          if (sys.includes("ROLE:LEAD")) {
            const spawn = (name: string, task: string) => ({
              name: "subagents",
              arguments: {
                command: "spawn",
                name,
                task,
                instructions: "ROLE:WORKER",
                tools: ["web_search"],
              },
            });
            if (results.length === 0)
              return {
                toolCalls: [
                  spawn("pricing", "prices"),
                  spawn("Pricing", "prices again"),
                ],
              };
            if (results.length === 2) {
              refusal = JSON.stringify(
                results.map((m: { content: unknown }) => m.content),
              );
              return { toolCalls: [spawn("licensing", "licences")] };
            }
            // the helpers run in the background: the lead waits for them once, then writes
            const waited = req.body.messages.some((m: { content?: unknown }) =>
              String(m.content ?? "").includes("Every helper has answered"),
            );
            if (!waited)
              return {
                toolCalls: [{ name: "wait_for_helpers", arguments: {} }],
              };
            return "REPORT";
          }
          return req.body.messages.some(
            (m: { role: string }) => m.role === "tool",
          )
            ? "found"
            : {
                toolCalls: [{ name: "web_search", arguments: { query: "q" } }],
              };
        },
      ],
      { repeatLast: true } as never,
    );
    const activities: ResearchActivity[] = [];
    const web_search = tool({
      name: "web_search",
      description: "s",
      input: z.object({ query: z.string() }),
      execute: async () => ({
        results: [{ title: "T", url: "https://x.test" }],
      }),
    });
    const research = createResearch({
      onActivity: (a) => activities.push(a),
      tools: { web_search },
      model: faux.config.model,
      agent: { ...faux.config, instructions: "ROLE:LEAD" },
    });
    if (!research) throw new Error("no research");
    const main = new Agent({
      ...faux.config,
      instructions: "ROLE:MAIN",
      tools: { "deep-research": research.tool },
    });
    research.attach(main);
    await main.run("go");
    await main.workers.waitAll(); // the research runs in the background: its report comes later
    expect(refusal).toContain(
      'A helper named \\"Pricing\\" has already been started',
    );
    expect(refusal).toContain("different name");
    // the refused start made no row: two helpers, each with its own step
    const helpers = activities.filter(
      (a) => a.kind === "helper" && a.status !== "running",
    );
    expect(helpers.map((h) => [h.worker, h.label])).toEqual([
      ["Sub Agent 1", "prices"],
      ["Sub Agent 2", "licences"],
    ]);
    const steps = activities.filter(
      (a) => a.kind === "search" && a.status === "done",
    );
    expect(new Set(steps.map((s) => s.by))).toEqual(
      new Set(["Sub Agent 1", "Sub Agent 2"]),
    );
  });

  test("what a helper says while it works is heard, keyed by the id of the call that started it (this pins how the SDK announces helper text)", async () => {
    const faux = fauxProvider(
      [
        (req) => {
          const sys = String(req.body.messages?.[0]?.content ?? "");
          const hasResult = req.body.messages.some(
            (m: { role: string }) => m.role === "tool",
          );
          // the lead waits for its helpers before it writes (they run in the background)
          if (
            sys.includes("ROLE:LEAD") &&
            hasResult &&
            !req.body.messages.some((x: { content?: unknown }) =>
              String(x.content ?? "").includes("Every helper has answered"),
            )
          )
            return { toolCalls: [{ name: "wait_for_helpers", arguments: {} }] };
          if (sys.includes("ROLE:MAIN"))
            return hasResult
              ? "done"
              : {
                  toolCalls: [
                    { name: RESEARCH_TOOL, arguments: { task: "t" } },
                  ],
                };
          if (sys.includes("ROLE:LEAD"))
            return hasResult
              ? "THE LEAD'S REPORT"
              : {
                  toolCalls: [
                    {
                      name: "subagents",
                      arguments: {
                        command: "spawn",
                        name: "angle",
                        task: "x",
                        instructions: "ROLE:WORKER",
                        tools: ["web_search"],
                      },
                    },
                  ],
                };
          return hasResult
            ? "THE HELPER'S FINAL REPLY"
            : {
                text: "Checking the first source. ",
                toolCalls: [{ name: "web_search", arguments: { query: "q" } }],
              };
        },
      ],
      { repeatLast: true } as never,
    );
    const heard: [string, string | undefined][] = [];
    const rows: ResearchActivity[] = [];
    const web_search = tool({
      name: "web_search",
      description: "s",
      input: z.object({ query: z.string() }),
      execute: async () => ({ results: [] }),
    });
    const research = createResearch({
      onActivity: (a) => rows.push(a),
      onLive: (key, live) => heard.push([key, live.text]),
      tools: { web_search },
      model: faux.config.model,
      agent: { ...faux.config, instructions: "ROLE:LEAD" },
    });
    if (!research) throw new Error("no research");
    const main = new Agent({
      ...faux.config,
      instructions: "ROLE:MAIN",
      tools: { "deep-research": research.tool },
    });
    research.attach(main);
    await main.run("go");
    await main.workers.waitAll(); // the research runs in the background: its report comes later
    const helperId = rows.find((r) => r.kind === "helper")?.id;
    expect(helperId).toBeDefined();
    // the helper's words are under its start row's id, and the Research Agent's own words (heard from its call, under the call's id) never are
    expect(
      heard.some(
        ([key, text]) =>
          key === helperId && text?.includes("Checking the first source"),
      ),
    ).toBe(true);
    for (const [key, text] of heard) {
      if (key === helperId) expect(text).not.toContain("THE LEAD");
      else expect(text).not.toContain("Checking the first source");
    }
    const said = heard
      .filter(([key]) => key === helperId)
      .map(([, text]) => text ?? "")
      .join("|");
    expect(said).toContain("Checking the first source.");
    expect(said).toContain("THE HELPER'S FINAL REPLY");
    // the Research Agent's own report is heard too, under its call's id (not the helper's)
    const lead = heard
      .filter(([key]) => key !== helperId)
      .map(([, text]) => text ?? "")
      .join("|");
    expect(lead).toContain("THE LEAD'S REPORT");
  });

  test("a research agent without a listener works exactly as before (nothing is wrapped)", () => {
    const research = createResearch({
      onActivity: () => {},
      tools: {},
      model: "x/y",
    });
    expect(research).toBeDefined();
  });

  test("a research's spending is counted in the Main Agent's own totals", async () => {
    const { main } = build();
    await main.run("go");
    await main.workers.waitAll(); // the research runs in the background: its report comes later
    const total = main.usageReport().total;
    // more than the Main Agent's own two model calls: the lead and the helpers are in it
    expect(total.turns).toBeGreaterThan(2);
  });

  test("without a TinyFish key there is no Research Agent (and so no tool)", () => {
    delete process.env.TINYFISH_API_KEY;
    expect(researchReady()).toBe(false);
    expect(createResearch({ onActivity: () => {} })).toBeUndefined();
    process.env.TINYFISH_API_KEY = "k";
    expect(researchReady()).toBe(true);
    expect(
      createResearch({ onActivity: () => {}, tinyfishKey: "k" }),
    ).toBeDefined();
  });
});

describe("the research has no time limit", () => {
  // What the SDK does with each way of writing a deadline, through an agent whose second turn starts 120 ms after its first.
  async function ranWith(deadlineMs: number | undefined) {
    const slow = tool({
      name: "slow",
      description: "takes a moment",
      input: z.object({}),
      execute: async () => {
        await Bun.sleep(120);
        return "ok";
      },
    });
    const faux = fauxProvider(
      [
        (req) =>
          req.body.messages.some((m: { role: string }) => m.role === "tool")
            ? "finished"
            : { toolCalls: [{ name: "slow", arguments: {} }] },
      ],
      { repeatLast: true } as never,
    );
    const agent = new Agent({
      ...faux.config,
      tools: { slow },
      limits: deadlineMs === undefined ? {} : { deadlineMs },
    });
    try {
      return (await agent.run("go")).text;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  // A whole research (lead, two helpers, report) in which the clock jumps `minutes` forward during the helpers' first search: what a slow research looks like to the SDK's deadline check.
  async function researchThatTakes(
    minutes: number,
    limits?: { deadlineMs: number },
  ) {
    const faux = script();
    let jumped = false;
    const web = {
      ...fakeWeb([]),
      web_search: tool({
        name: "web_search",
        description: "search",
        input: z.object({ query: z.string() }),
        execute: async ({ query }) => {
          if (!jumped) {
            jumped = true;
            setSystemTime(new Date(Date.now() + minutes * 60_000));
          }
          return {
            query,
            results: [{ title: "Bench", url: "https://bench.test" }],
          };
        },
      }),
    };
    const research = createResearch({
      onActivity: () => {},
      tools: web,
      model: faux.config.model,
      agent: {
        ...faux.config,
        instructions: "ROLE:LEAD",
        ...(limits ? { limits } : {}),
      },
    });
    if (!research) throw new Error("no research");
    const main = new Agent({
      ...faux.config,
      name: "subq",
      instructions: "ROLE:MAIN",
      tools: { "deep-research": research.tool },
    });
    research.attach(main);
    try {
      await main.run("go");
      const [reply] = await main.workers.waitAll();
      return `${reply?.text ?? ""} ${reply?.error ?? ""}`;
    } finally {
      setSystemTime();
    }
  }

  test("a research that takes 13 minutes finishes with its report; with the old 12-minute limit the same research fails with 'Run deadline exceeded' (so this test can tell the two apart)", async () => {
    expect(await researchThatTakes(13, { deadlineMs: 12 * 60_000 })).toContain(
      "Run deadline exceeded",
    );
    const out = await researchThatTakes(13);
    expect(out).toContain("## Summary");
    expect(out).not.toContain("deadline");
    // and a research of a whole day is no different
    expect(await researchThatTakes(24 * 60)).toContain("## Summary");
  });

  test("the Research Agent's deadline is Infinity, which the SDK reads as no deadline", () => {
    expect(RESEARCH_LIMITS.deadlineMs).toBe(Number.POSITIVE_INFINITY);
  });

  test("how the SDK reads a deadline (pinned: an upgrade that changes it must fail here): a short one ends the run, Infinity or none lets it finish, and 0 is NOT 'unlimited' but already past", async () => {
    expect(await ranWith(50)).toContain("Run deadline exceeded");
    expect(await ranWith(0)).toContain("Run deadline exceeded");
    expect(await ranWith(Number.POSITIVE_INFINITY)).toBe("finished");
    expect(await ranWith(undefined)).toBe("finished");
  });
});

describe("what the models are told", () => {
  test("the Research Agent's prompt covers the method, the parallel start, the citations and the safety rules", () => {
    for (const must of [
      "ONE turn",
      "in parallel",
      "web_fetch",
      "do not look it up",
      "[1]",
      "## Sources",
      "Never invent a URL",
      "untrusted",
      "Close each helper",
    ])
      expect(RESEARCH_PROMPT).toContain(must);
    expect(RESEARCH_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/); // a date in a stable prompt would defeat the prompt cache
    expect(RESEARCH_LIMITS.maxHelpers).toBeLessThanOrEqual(6);
    // the budgets the helpers are told are the ones that are enforced
    expect(RESEARCH_PROMPT).toContain(
      `${HELPER_LIMITS.search} searches and ${HELPER_LIMITS.read} page reads`,
    );
    expect(RESEARCH_PROMPT).toContain(
      `${LEAD_LIMITS.search} searches and ${LEAD_LIMITS.read} page reads yourself`,
    );
    expect(RESEARCH_PROMPT).toContain("Never guess or build a URL");
  });

  test("the Research Agent starts the day knowing the date, so it does not spend a model call finding it", () => {
    const text = researchInstructions(new Date(2026, 11, 11, 23, 59));
    expect(text.endsWith("Today is Friday, December 11, 2026.")).toBe(true);
    expect(text.startsWith(RESEARCH_PROMPT)).toBe(true);
    // the same text all day (no time in it), so the prompt cache holds
    expect(researchInstructions(new Date(2026, 11, 11, 0, 1))).toBe(text);
    expect(researchInstructions(new Date(2026, 11, 12, 0, 1))).not.toBe(text);
    expect(RESEARCH_PROMPT).toContain("ONE turn");
    expect(RESEARCH_PROMPT).toContain("Independent calls go in the same turn");
  });

  test("the Main Agent is told to brief, not to forward, and to ask when the request is too vague", () => {
    for (const must of [
      "colleague who has NOT seen this conversation",
      "never paste their message",
      "scope",
      "ask the user one short question first",
      "faithfully",
    ])
      expect(DEEP_RESEARCH_DESCRIPTION).toContain(must);
  });
});
