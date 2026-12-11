// The flat list of what the Research Agent did, arranged for reading: its own steps, and for every helper what it was asked, each step it took and what it replied.
import type { ResearchActivity } from "./protocol";

/** One helper: the row that started it (the assignment and the reply) and every step it took. */
export interface HelperGroup {
  /** "Helper 2". */
  worker: string;
  /** The row that started it; missing for a helper that was never started by the Research Agent (a step from an unknown helper). */
  spawn?: ResearchActivity;
  steps: ResearchActivity[];
  /** How it stands: the start row's status, or from its steps when there is no start row. */
  status: ResearchActivity["status"];
}

export interface ResearchView {
  /** The Research Agent's own steps (what it did itself, besides starting helpers). */
  lead: ResearchActivity[];
  /** The helpers in the order they were started. */
  helpers: HelperGroup[];
}

/** The activity arranged by who did it; each list keeps the order things happened in. */
export function groupResearch(
  activities: readonly ResearchActivity[],
): ResearchView {
  const lead: ResearchActivity[] = [];
  const groups = new Map<string, HelperGroup>();
  const groupFor = (worker: string): HelperGroup => {
    let group = groups.get(worker);
    if (!group) {
      group = { worker, steps: [], status: "running" };
      groups.set(worker, group);
    }
    return group;
  };
  for (const a of activities) {
    if (a.kind === "helper") {
      groupFor(a.worker ?? a.label).spawn = a;
    } else if (a.by === "lead") {
      lead.push(a);
    } else {
      groupFor(a.by).steps.push(a);
    }
  }
  const helpers = [...groups.values()];
  for (const group of helpers) group.status = helperStatus(group);
  return { lead, helpers };
}

/** How a set of steps stands as a whole: going while one is going, stopped if the research was stopped under it, else done (a step that failed is a fact about that step, not the whole). */
export function stepsStatus(
  steps: readonly ResearchActivity[],
): ResearchActivity["status"] {
  if (steps.some((s) => s.status === "running")) return "running";
  return steps.some((s) => s.status === "stopped") ? "stopped" : "done";
}

// A helper with a start row is as that row says; one without goes by its steps.
function helperStatus(group: HelperGroup): ResearchActivity["status"] {
  return group.spawn ? group.spawn.status : stepsStatus(group.steps);
}

/** What a list of steps adds up to, as "8 searches · 6 pages"; empty when there are none. */
export function stepCounts(steps: readonly ResearchActivity[]): string {
  const n = (kind: ResearchActivity["kind"]) =>
    steps.filter((s) => s.kind === kind).length;
  const part = (count: number, one: string, many: string) =>
    count > 0 ? [`${count} ${count === 1 ? one : many}`] : [];
  return [
    ...part(n("search"), "search", "searches"),
    ...part(n("read"), "page", "pages"),
    ...part(n("tool"), "other call", "other calls"),
  ].join(" · ");
}
