// Hard limits on how much web work one agent of a research may do. The Research Agent's prompt asks for ten to twenty-five pages read well, but a prompt is a request: in the first real
// run the helpers made 83 to 119 steps each (181 searches and 264 pages in all, 10 million input tokens) and the model never stopped by itself. So the limit is enforced: a call
// past it is BLOCKED (the SDK's `beforeTool` hook), and the block message says to stop and write the answer. Pure: it only counts.
import type { HookCall, HookWhere } from "./research";

/** How many searches and page reads one agent may make. */
export interface BudgetLimits {
  search: number;
  read: number;
}

/** The Research Agent itself (it fills gaps and checks the claims the answer rests on). */
export const LEAD_LIMITS: BudgetLimits = { search: 6, read: 6 };
/** One helper (one sub-question each). */
export const HELPER_LIMITS: BudgetLimits = { search: 8, read: 8 };

export interface ResearchBudget {
  /** Counts the call if it is allowed (returns undefined), or says why it is not (the text goes back to the model as the call's error). Calls that are not searches or reads are always allowed. */
  check(call: HookCall, where: HookWhere): string | undefined;
  /** A new research begins: every count starts again. */
  reset(): void;
}

export function createResearchBudget(
  limits: { lead?: BudgetLimits; helper?: BudgetLimits } = {},
  /** The Research Agent's own name: it is how its calls are told from a helper's. */
  leadName = "research-agent",
): ResearchBudget {
  const lead = limits.lead ?? LEAD_LIMITS;
  const helper = limits.helper ?? HELPER_LIMITS;
  const used = new Map<string, { search: number; read: number }>();

  return {
    reset: () => used.clear(),
    check(call, where) {
      const kind =
        call.name === "web_search"
          ? "search"
          : call.name === "web_fetch"
            ? "read"
            : undefined;
      if (!kind) return undefined;
      const isLead = where.agentName === leadName;
      const cap = (isLead ? lead : helper)[kind];
      const key = where.sessionId ?? where.agentName ?? "unknown";
      const count = used.get(key) ?? { search: 0, read: 0 };
      if (count[kind] >= cap) {
        const what = kind === "search" ? "searches" : "page reads";
        const next = isLead
          ? "Write the report now from what you have, and say what is still unknown."
          : "Write your final answer now from what you have, and say what you could not find.";
        return `Budget used up: you have already made ${cap} ${what}, which is the most allowed. Do not call ${kind === "search" ? "web_search" : "web_fetch"} again. ${next}`;
      }
      count[kind] += 1;
      used.set(key, count);
      return undefined;
    },
  };
}
