"use client";

import { ChevronRight } from "lucide-react";
import {
  type ComponentType,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { duration } from "@/lib/format";
import type { ResearchActivity, ResearchLive } from "@/lib/protocol";
import { stepCounts } from "@/lib/research-groups";
import { statusWord } from "@/lib/tools";
import "@/styles/research.css";
import Collapsible from "./Collapsible";
import ResearchStep from "./ResearchStep";

/** What an agent is saying right now: its reasoning (when SubQ left it readable) and its words, the end of them, following the newest. */
export const LiveBox = ({ live }: { live: ResearchLive }) => {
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

/** One agent (a research's helper, or a sub agent of the Main Agent) as a row: its name, what it was asked, how much it has done, how it stands. Opened, it shows its whole task, every step it took and what it replied. */
export const AgentRow = ({
  name,
  icon: Icon,
  query,
  task,
  reply,
  steps,
  status,
  ms,
  live,
  openWhileRunning,
}: {
  name: string;
  icon: ComponentType<{
    size?: number;
    "aria-hidden"?: boolean | "true" | "false";
  }>;
  query: string;
  task?: string;
  reply?: string;
  steps: readonly ResearchActivity[];
  status: ResearchActivity["status"];
  ms?: number;
  /** What it is saying right now (only while it works). */
  live?: ResearchLive;
  /** Opens by itself while the agent works, to show what it is doing, and folds when it ends (the person can still open and close it). */
  openWhileRunning?: boolean;
}) => {
  const running = status === "running";
  const [open, setOpen] = useState(Boolean(openWhileRunning) && running);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (openWhileRunning) setOpen(running);
  }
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
