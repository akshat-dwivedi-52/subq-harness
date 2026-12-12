"use client";

import { Bot, Telescope } from "lucide-react";
import { useEffect, useState } from "react";
import { duration } from "@/lib/format";
import type {
  ResearchActivity,
  ResearchLive,
  ToolCallInfo,
} from "@/lib/protocol";
import { agentLabel, researchStats } from "@/lib/research";
import {
  groupResearch,
  type HelperGroup,
  stepsStatus,
} from "@/lib/research-groups";
import "@/styles/research.css";
import { AgentRow } from "./AgentRow";

// Seconds that tick while the research runs, so the clock moves without the server saying anything.
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

const HelperRow = ({
  group,
  live,
}: {
  group: HelperGroup;
  live?: ResearchLive;
}) => (
  <AgentRow
    live={live}
    name={agentLabel(group.worker)}
    icon={Bot}
    query={group.spawn?.label ?? ""}
    task={group.spawn?.task}
    reply={group.spawn?.text}
    steps={group.steps}
    status={group.status}
    ms={group.spawn?.ms}
  />
);

/**
 * What the Research Agent is doing, inside its row: the clock and the counts, then one row per helper it started (its assignment, how much it has done so far, how it stands) and one for
 * the Research Agent's own steps. Every row opens to the whole story: the task, each search and page with what came back, and the helper's reply. Live while the research runs, and saved
 * with the chat once it ends.
 */
const ResearchPanel = ({
  activities,
  status,
  callId,
  live,
}: {
  activities: readonly ResearchActivity[];
  /** The research call's own status: running, or how it ended. */
  status: ToolCallInfo["status"];
  /** The research call's id: the Research Agent's own live text is kept under it. */
  callId?: string;
  /** What the agents of the research are saying right now: a helper under its start row's id, the Research Agent under `callId`. */
  live?: Readonly<Record<string, ResearchLive>>;
}) => {
  const running = status === "running";
  const now = useNow(running);
  const stats = researchStats(activities);
  const { lead, helpers } = groupResearch(activities);
  // What the Research Agent itself is writing (its plan, then its report), while the research runs.
  const leadLive = running && callId ? live?.[callId] : undefined;

  const first = activities.reduce(
    (t, a) => Math.min(t, a.at),
    Number.POSITIVE_INFINITY,
  );
  const counts = [
    stats.searches > 0 &&
      `${stats.searches} ${stats.searches === 1 ? "search" : "searches"}`,
    stats.pages > 0 && `${stats.pages} ${stats.pages === 1 ? "page" : "pages"}`,
    stats.helpers > 0 &&
      `${stats.helpers} ${stats.helpers === 1 ? "sub agent" : "sub agents"}`,
  ].filter(Boolean);
  const meta = [
    running && activities.length > 0 && duration(Math.max(0, now - first)),
    ...counts,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="research" data-status={status}>
      <div className="research-meta">
        {activities.length === 0
          ? running
            ? "Starting the Research Agent…"
            : "No steps were recorded."
          : meta}
      </div>

      {(helpers.length > 0 || lead.length > 0 || leadLive) && (
        <ul className="tool-calls nested" aria-label="Sub agents">
          {helpers.map((group) => (
            <HelperRow
              key={group.worker}
              group={group}
              live={group.spawn ? live?.[group.spawn.id] : undefined}
            />
          ))}
          {(lead.length > 0 || leadLive) && (
            <AgentRow
              name="Research Agent"
              icon={Telescope}
              query=""
              steps={lead}
              // while it is writing it is going, even between two steps
              status={leadLive ? "running" : stepsStatus(lead)}
              live={leadLive}
            />
          )}
        </ul>
      )}
    </div>
  );
};

export default ResearchPanel;
