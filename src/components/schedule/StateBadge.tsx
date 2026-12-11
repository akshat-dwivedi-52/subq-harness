import type { ScheduledAction } from "@/lib/schedule";

/** What state to show: a run going now beats the stored state. */
export function stateOf(
  action: ScheduledAction,
): "running" | "waiting" | "missed" | "done" {
  if (action.running || action.state === "cooking") return "running";
  return action.state === "missed" || action.state === "done"
    ? action.state
    : "waiting";
}

const LABELS = {
  running: "Running",
  waiting: "Waiting",
  missed: "Missed",
  done: "Done",
} as const;

/** A small pill with a dot: running (pulsing), waiting, missed (amber), done. */
const StateBadge = ({ action }: { action: ScheduledAction }) => {
  const state = stateOf(action);
  return <span className={`pill state ${state}`}>{LABELS[state]}</span>;
};

export default StateBadge;
