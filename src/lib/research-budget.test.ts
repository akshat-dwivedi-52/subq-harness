import { describe, expect, test } from "bun:test";
import {
  createResearchBudget,
  HELPER_LIMITS,
  LEAD_LIMITS,
} from "./research-budget";

const LEAD = {
  agentName: "research-agent",
  sessionId: "c-abc-sub-deep-research-aaaa1111",
};
const helper = (hash: string) => ({
  agentName: "researcher",
  sessionId: `c-abc-aaaa1111-sub-researcher-${hash}`,
});
const search = (id: string) => ({
  id,
  name: "web_search",
  arguments: { query: id },
});
const read = (id: string) => ({
  id,
  name: "web_fetch",
  arguments: { url: `https://x.test/${id}` },
});

describe("createResearchBudget", () => {
  test("a helper may search up to its limit, then the next search is blocked with an instruction to stop", () => {
    const budget = createResearchBudget();
    for (let i = 0; i < HELPER_LIMITS.search; i++)
      expect(budget.check(search(`s${i}`), helper("1"))).toBeUndefined();
    const blocked = budget.check(search("over"), helper("1"));
    expect(blocked).toContain(`already made ${HELPER_LIMITS.search} searches`);
    expect(blocked).toContain("Do not call web_search again");
    expect(blocked).toContain("final answer now");
  });

  test("searches and page reads are counted apart: spending the searches leaves the reads", () => {
    const budget = createResearchBudget({ helper: { search: 2, read: 3 } });
    budget.check(search("a"), helper("1"));
    budget.check(search("b"), helper("1"));
    expect(budget.check(search("c"), helper("1"))).toBeDefined();
    for (let i = 0; i < 3; i++)
      expect(budget.check(read(`r${i}`), helper("1"))).toBeUndefined();
    expect(budget.check(read("r3"), helper("1"))).toContain("page reads");
  });

  test("every helper has its own allowance, and the lead has its own", () => {
    const budget = createResearchBudget({
      helper: { search: 1, read: 1 },
      lead: { search: 3, read: 3 },
    });
    expect(budget.check(search("a"), helper("1"))).toBeUndefined();
    expect(budget.check(search("b"), helper("1"))).toBeDefined();
    expect(budget.check(search("c"), helper("2"))).toBeUndefined(); // another helper
    for (let i = 0; i < 3; i++)
      expect(budget.check(search(`l${i}`), LEAD)).toBeUndefined();
    const lead = budget.check(search("l3"), LEAD);
    expect(lead).toContain("Write the report now");
    // by default the lead only fills gaps and checks claims, so its allowance is the smaller one
    expect(LEAD_LIMITS.search).toBeLessThanOrEqual(HELPER_LIMITS.search);
  });

  test("other tools are never limited, and a blocked call does not count", () => {
    const budget = createResearchBudget({ helper: { search: 1, read: 1 } });
    for (const name of ["get_datetime", "subagents", "anything_else"])
      expect(
        budget.check({ id: "x", name, arguments: {} }, helper("1")),
      ).toBeUndefined();
    budget.check(search("a"), helper("1"));
    for (let i = 0; i < 5; i++)
      expect(budget.check(search(`b${i}`), helper("1"))).toBeDefined();
  });

  test("reset gives everyone a fresh allowance", () => {
    const budget = createResearchBudget({ helper: { search: 1, read: 1 } });
    budget.check(search("a"), helper("1"));
    expect(budget.check(search("b"), helper("1"))).toBeDefined();
    budget.reset();
    expect(budget.check(search("c"), helper("1"))).toBeUndefined();
  });
});
