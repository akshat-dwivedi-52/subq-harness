"use client";

import {
  ChevronRight,
  Clock8,
  FileText,
  Globe,
  type LucideIcon,
  Telescope,
  Terminal,
  ToolCase,
} from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { duration } from "@/lib/format";
import type { ToolItem } from "@/lib/reply-groups";
import { RESEARCH_TOOL } from "@/lib/research";
import { drivenAgent } from "@/lib/subagents";
import { describeTool, statusWord, type ToolIcon } from "@/lib/tools";
import AgentIcon from "./AgentIcon";
import { AgentRow } from "./AgentRow";
import ApprovalCard from "./ApprovalCard";
import { useChat } from "./ChatProvider";
import Collapsible from "./Collapsible";
import ResearchPanel from "./ResearchPanel";

const ICONS: Record<ToolIcon, LucideIcon> = {
  tool: ToolCase,
  globe: Globe,
  clock: Clock8,
  research: Telescope,
  file: FileText,
  terminal: Terminal,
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
  // A tool that is waiting for the person's answer shows its question here, and opens by itself to do so. Once it is answered (allowed or refused) the row folds again: its request and its
  // result are a click away. If the person opened or closed the row themselves meanwhile, it is theirs and stays as they left it.
  const { state } = useChat();
  const approval = state.approvals.find((a) => a.callId === call.id);
  const [asked, setAsked] = useState(false);
  const [openedByQuestion, setOpenedByQuestion] = useState(false);
  if (asked !== (approval !== undefined)) {
    setAsked(approval !== undefined);
    if (approval) {
      if (!open) {
        setOpen(true);
        setOpenedByQuestion(true);
      }
    } else if (openedByQuestion) {
      setOpen(false);
      setOpenedByQuestion(false);
    }
  }
  const bodyId = `tool-${useId()}`;
  const { name, icon, query, actionId } = describeTool(call);
  const Icon = ICONS[icon];
  // While a research works, the room belongs to what it is doing; its brief is already in the row's line and shows in full once the research has ended.
  const hasArgs = Object.keys(call.args).length > 0 && !(isResearch && running);
  const hasActivity = isResearch && (running || (research?.length ?? 0) > 0);
  const hasResult = call.result !== undefined;
  // A lone box needs no label; with several they say which is which.
  const waiting = running && !isResearch && !approval;
  const sections = [
    hasActivity,
    approval !== undefined,
    hasArgs,
    hasResult || waiting,
  ].filter(Boolean).length;
  const label = (text: string) => (sections > 1 ? text : undefined);
  const word = approval ? "waiting for you" : statusWord(call.status);

  return (
    <li className="tool-row" data-status={call.status}>
      <button
        type="button"
        className={`tool-head${open ? " open" : ""}`}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOpen((o) => !o);
          setOpenedByQuestion(false);
        }}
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
          {approval && <ApprovalCard approval={approval} />}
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

// The SDK's one-line header on a sub agent's answer ("[worker pricing-1a2b3c4d] replied:"): the row says who answered, so the Reply box shows only what was said.
const WORKER_HEADER = /^\[worker [^\]]+\] (replied|failed):\s*/;

/**
 * A call that sends one of the Main Agent's own sub agents to work (starting it, or giving it more to do), drawn exactly like an agent of a deep research: a row that opens to what it was
 * asked, every step it took (each search with its hits, each page with its text), what it is saying right now, and what it replied. It opens by itself while the sub agent works.
 */
const SubAgentRow = ({ call, research, live }: ToolItem) => {
  const { name, query } = describeTool(call);
  const task = typeof call.args.task === "string" ? call.args.task : undefined;
  const result = call.result;
  // The SDK reports a sub agent that broke as a normal answer that says "failed:": the row should say so too.
  const failed =
    result !== undefined && /^\[worker [^\]]+\] failed:/.test(result);
  return (
    <AgentRow
      name={name}
      icon={AgentIcon}
      query={query}
      task={task}
      reply={result?.replace(WORKER_HEADER, "")}
      steps={research ?? []}
      status={failed ? "error" : call.status}
      ms={call.durationMs}
      live={live?.[call.id]}
      openWhileRunning
    />
  );
};

/** The tool calls of a stretch of the reply with nothing visible between them, as ONE bordered block (the reference harness's tool block): a row per call, its request and result a click away. */
const ToolCalls = ({ items }: { items: ToolItem[] }) => (
  <ul className="tool-calls" aria-label="Tool calls">
    {items.map((item) =>
      drivenAgent({
        id: item.call.id,
        name: item.call.name,
        arguments: item.call.args,
      }) ? (
        <SubAgentRow key={item.call.id} {...item} />
      ) : (
        <ToolRow key={item.call.id} {...item} />
      ),
    )}
  </ul>
);

export default ToolCalls;
