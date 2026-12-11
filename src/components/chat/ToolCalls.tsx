"use client";

import {
  ChevronRight,
  Clock8,
  Globe,
  type LucideIcon,
  Telescope,
  ToolCase,
} from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { duration } from "@/lib/format";
import type { ToolCallInfo } from "@/lib/protocol";
import type { ToolItem } from "@/lib/reply-groups";
import { RESEARCH_TOOL } from "@/lib/research";
import { describeTool, statusWord, type ToolIcon } from "@/lib/tools";
import Collapsible from "./Collapsible";
import ResearchPanel from "./ResearchPanel";

const ICONS: Record<ToolIcon, LucideIcon> = {
  tool: ToolCase,
  globe: Globe,
  clock: Clock8,
  research: Telescope,
};

// The request as the box shows it: a call with one text argument (the research brief) as that text, anything else as indented JSON.
function requestText(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  const [only] = entries;
  if (entries.length === 1 && typeof only?.[1] === "string") return only[1];
  return JSON.stringify(args, null, 2);
}

/** One section of an opened row: a tinted box, with a small label above it when the row has more than one. */
const Section = ({
  label,
  children,
}: {
  label?: string;
  children: React.ReactNode;
}) => (
  <>
    {label && <h4 className="tool-label">{label}</h4>}
    {children}
  </>
);

const ToolRow = ({ call, research, live }: ToolItem) => {
  const isResearch = call.name === RESEARCH_TOOL;
  const running = call.status === "running";
  // A research opens by itself while it works, to show what it is doing, and folds when it ends; every other call stays shut until it is opened.
  const [open, setOpen] = useState(isResearch && running);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (isResearch) setOpen(running);
  }
  const bodyId = `tool-${useId()}`;
  const { name, icon, query, actionId } = describeTool(call);
  const Icon = ICONS[icon];
  // While a research works, the room belongs to what it is doing; its brief is already in the row's line and shows in full once the research has ended.
  const hasArgs = Object.keys(call.args).length > 0 && !(isResearch && running);
  const hasActivity = isResearch && (running || (research?.length ?? 0) > 0);
  const hasResult = call.result !== undefined;
  // A lone box needs no label; with several they say which is which.
  const waiting = running && !isResearch;
  const sections = [hasActivity, hasArgs, hasResult || waiting].filter(
    Boolean,
  ).length;
  const label = (text: string) => (sections > 1 ? text : undefined);
  const word = statusWord(call.status);

  return (
    <li className="tool-row" data-status={call.status}>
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
        {word && <span className="tool-status">{word}</span>}
        {call.durationMs !== undefined && (
          <span className="tool-time">{duration(call.durationMs)}</span>
        )}
        <ChevronRight className="chevron" size={16} aria-hidden="true" />
      </button>

      <Collapsible open={open} id={bodyId}>
        <div className="tool-body">
          {actionId && (
            <Link
              className="tool-link"
              href={`/schedule?id=${encodeURIComponent(actionId)}`}
            >
              Open on the Scheduled page
            </Link>
          )}
          {hasActivity && (
            <Section label={label("Activity")}>
              <ResearchPanel
                activities={research ?? []}
                status={call.status}
                callId={call.id}
                live={live}
              />
            </Section>
          )}
          {hasArgs && (
            <Section label={label("Request")}>
              <div className={`tool-box${isResearch ? " wrap" : ""}`}>
                {requestText(call.args)}
              </div>
            </Section>
          )}
          {hasResult ? (
            <Section
              label={label(call.status === "error" ? "Error" : "Result")}
            >
              <div className={`tool-box${isResearch ? " wrap" : ""}`}>
                {call.result || "No output."}
              </div>
            </Section>
          ) : (
            waiting && <div className="tool-box">Waiting for the result…</div>
          )}
        </div>
      </Collapsible>
    </li>
  );
};

/** The tool calls of a stretch of the reply with nothing visible between them, as ONE bordered block (the reference harness's tool block): a row per call, its request and result a click away. */
const ToolCalls = ({ items }: { items: ToolItem[] }) => (
  <ul className="tool-calls" aria-label="Tool calls">
    {items.map((item) => (
      <ToolRow key={item.call.id} {...item} />
    ))}
  </ul>
);

export default ToolCalls;
