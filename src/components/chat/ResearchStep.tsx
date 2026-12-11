"use client";

import {
  ChevronRight,
  ExternalLink,
  FileText,
  Search,
  ToolCase,
} from "lucide-react";
import { useId, useState } from "react";
import { duration } from "@/lib/format";
import type { ResearchActivity, ResearchSource } from "@/lib/protocol";
import { hostOf, shortUrl } from "@/lib/research";
import { statusWord } from "@/lib/tools";
import Collapsible from "./Collapsible";

const ICONS = {
  search: Search,
  read: FileText,
  tool: ToolCase,
  helper: ToolCase,
} as const;

// A link to a page a source named: only web addresses are made links, and they open in a new tab without handing it this page.
const Link = ({ url, children }: { url: string; children: React.ReactNode }) =>
  /^https?:\/\//i.test(url) ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );

/** What a search found: each hit with its title (a link), where it is from and what the search said about it. */
const Hits = ({ sources }: { sources: readonly ResearchSource[] }) =>
  sources.length === 0 ? (
    <div className="rsrc-none">No results.</div>
  ) : (
    <ol className="rsrc-list">
      {sources.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a finished search result is never reordered, and one address can appear twice in it
        <li key={`${s.url ?? s.title ?? ""}-${i}`}>
          <div className="rsrc-title">
            {s.url ? (
              <Link url={s.url}>{s.title ?? shortUrl(s.url)}</Link>
            ) : (
              s.title
            )}
          </div>
          {(s.url || s.snippet) && (
            <div className="rsrc-meta">
              {s.url && (
                <span className="rsrc-host">{hostOf(s.url) ?? s.url}</span>
              )}
              {s.snippet}
            </div>
          )}
        </li>
      ))}
    </ol>
  );

// What opening a step shows: a search's hits, a page's start with its link, a tool's result or an error's text.
function Result({ step }: { step: ResearchActivity }) {
  if (step.kind === "search" && step.status !== "error" && step.sources)
    return <Hits sources={step.sources} />;
  return (
    <>
      {step.kind === "read" && /^https?:\/\//i.test(step.label) && (
        <a
          className="rstep-open"
          href={step.label}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={12} aria-hidden="true" />
          {step.label}
        </a>
      )}
      <div className="tool-box wrap">
        {step.text ?? step.detail ?? "No output."}
      </div>
    </>
  );
}

/** One thing a helper (or the Research Agent) did: a search, a page read or another tool, in a line that opens to what came back. */
const ResearchStep = ({ step }: { step: ResearchActivity }) => {
  const [open, setOpen] = useState(false);
  const bodyId = `rstep-${useId()}`;
  const Icon = ICONS[step.kind];
  const word = statusWord(step.status);
  // A step still going has nothing to show yet.
  const openable = step.status !== "running";
  const label = step.kind === "read" ? shortUrl(step.label) : step.label;

  return (
    <li className="rstep" data-status={step.status}>
      <button
        type="button"
        className={`rstep-head${open ? " open" : ""}`}
        aria-expanded={openable ? open : undefined}
        aria-controls={openable ? bodyId : undefined}
        disabled={!openable}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon size={14} aria-hidden="true" />
        <span className="rstep-label" title={step.label}>
          {label}
        </span>
        {step.detail && step.status !== "error" && (
          <span className="rstep-detail">{step.detail}</span>
        )}
        {word && <span className="rstep-status">{word}</span>}
        {step.ms !== undefined && (
          <span className="rstep-time">{duration(step.ms)}</span>
        )}
        <ChevronRight
          className="chevron"
          size={14}
          aria-hidden="true"
          style={openable ? undefined : { visibility: "hidden" }}
        />
      </button>
      {openable && (
        <Collapsible open={open} id={bodyId}>
          <div className="rstep-body">
            <Result step={step} />
          </div>
        </Collapsible>
      )}
    </li>
  );
};

export default ResearchStep;
