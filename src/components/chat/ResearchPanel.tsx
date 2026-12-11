"use client";

import { Bot, ChevronRight, Telescope } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { duration } from "@/lib/format";
import type {
  ResearchActivity,
  ResearchLive,
  ToolCallInfo,
} from "@/lib/protocol";
import { researchStats } from "@/lib/research";
import {
  groupResearch,
  type HelperGroup,
  stepCounts,
  stepsStatus,
} from "@/lib/research-groups";
import { statusWord } from "@/lib/tools";
import "@/styles/research.css";
import Collapsible from "./Collapsible";
import ResearchStep from "./ResearchStep";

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

/** What an agent is saying right now: its reasoning (when SubQ left it readable) and its words, the end of them, following the newest. */
const LiveBox = ({ live }: { live: ResearchLive }) => {
  const box = useRef<HTMLDivElement>(null);
  // keep the newest words in view as the box fills
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the text is the trigger, not an input
  useLayoutEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [live.text, live.thinking]);
  return (
    <div className="tool-box wrap live" ref={box} aria-live="off">
      {live.thinking && <p className="live-thinking">{live.thinking}</p>}
      {live.text && <p className="live-text">{live.text}</p>}
    </div>
  );
};

/** One agent of the research as a row: its name, what it was asked, how much it has done, how it stands. Opened, it shows its whole task, every step it took and what it replied. */
const AgentRow = ({
  name,
  icon: Icon,
  query,
  task,
  reply,
  steps,
  status,
  ms,
  live,
}: {
  name: string;
  icon: typeof Bot;
  query: string;
  task?: string;
  reply?: string;
  steps: readonly ResearchActivity[];
  status: ResearchActivity["status"];
  ms?: number;
  /** What it is saying right now (only while it works). */
  live?: ResearchLive;
}) => {
  const [open, setOpen] = useState(false);
  const bodyId = `agent-${useId()}`;
  const word = statusWord(status);
  const counts = stepCounts(steps);

  return (
    <li className="tool-row" data-status={status}>
      <button
        type="button"
        className={`tool-head${open ? " open" : ""}`}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon size={20} aria-hidden="true" />
        <span className="tool-name">{name}</span>
        <span className="tool-query" title={query}>
          {query}
        </span>
        {counts && <span className="agent-counts">{counts}</span>}
        {word && <span className="tool-status">{word}</span>}
        {ms !== undefined && <span className="tool-time">{duration(ms)}</span>}
        <ChevronRight className="chevron" size={16} aria-hidden="true" />
      </button>
      <Collapsible open={open} id={bodyId}>
        <div className="tool-body">
          {task && (
            <>
              <h4 className="tool-label">Task</h4>
              <div className="tool-box wrap">{task}</div>
            </>
          )}
          {steps.length > 0 && (
            <>
              <h4 className="tool-label">
                {task || reply ? "Steps" : "What it did"}
              </h4>
              <ul className="rsteps">
                {steps.map((step) => (
                  <ResearchStep key={step.id} step={step} />
                ))}
              </ul>
            </>
          )}
          {live && status === "running" && (
            <>
              <h4 className="tool-label">Now</h4>
              <LiveBox live={live} />
            </>
          )}
          {reply && (
            <>
              <h4 className="tool-label">Reply</h4>
              <div className="tool-box wrap">{reply}</div>
            </>
          )}
          {steps.length === 0 && !reply && !task && !live && (
            <div className="tool-box">Nothing yet.</div>
          )}
        </div>
      </Collapsible>
    </li>
  );
};

const HelperRow = ({
  group,
  live,
}: {
  group: HelperGroup;
  live?: ResearchLive;
}) => (
  <AgentRow
    live={live}
    name={group.worker}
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
      `${stats.helpers} ${stats.helpers === 1 ? "helper" : "helpers"}`,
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
        <ul className="tool-calls nested" aria-label="Helpers">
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
