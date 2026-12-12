"use client";

import { useEffect, useState } from "react";
import { compact, duration, usd } from "@/lib/format";
import type { RunDetail, RunSummary, ScheduledAction } from "@/lib/schedule";
import { momentOf, whenLabel } from "@/lib/schedule-form";
import { api } from "./api";
import RunDialog from "./RunDialog";

// How many past runs show before "Show all".
const SHOWN = 5;

// How long a run took, or an en dash.
function took(run: RunSummary): string {
  const start = momentOf(run.startedAt);
  const end = momentOf(run.finishedAt);
  if (!start || !end) return "–";
  const ms = end.getTime() - start.getTime();
  return ms >= 0 ? duration(ms) : "–";
}

/**
 * The run history of one action, newest first: when, how it ended, how long, calls, tokens and cost (an unknown cost is `?`, never 0). A click opens the run in full.
 * It is read again whenever the action's last run or state changes, which is when the live list moves.
 */
const RunsPanel = ({ action }: { action: ScheduledAction }) => {
  const [runs, setRuns] = useState<RunSummary[] | undefined>();
  const [open, setOpen] = useState<RunDetail | undefined>();
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const signature = `${action.lastRun?.file ?? ""}|${action.state}|${action.running}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature only says "read it again"
  useEffect(() => {
    let cancelled = false;
    api
      .runs(action.id)
      .then((r) => {
        if (!cancelled) setRuns(r.runs);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [action.id, signature]);

  const show = async (file: string) => {
    setError(undefined);
    try {
      setOpen((await api.show(action.id, file)).run);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section aria-label="Run history">
      <div className="section-head">
        <h2>Past runs</h2>
        {runs && runs.length > 0 && (
          <span className="muted">
            {runs.length} {runs.length === 1 ? "run" : "runs"}
          </span>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {runs === undefined && !error && <p className="empty-note">Loading…</p>}
      {runs?.length === 0 && (
        <p className="empty-note">
          No run yet. Use “Run now” to try it, or wait for the delivery time.
        </p>
      )}
      {runs && runs.length > 0 && (
        <ul className="runs">
          <li className="run head" aria-hidden="true">
            <span>When</span>
            <span>Result</span>
            <span>Took</span>
            <span>Calls</span>
            <span>Tokens</span>
            <span>Cost</span>
          </li>
          {(all ? runs : runs.slice(0, SHOWN)).map((run) => (
            <li key={run.file}>
              <button
                type="button"
                className="run"
                title={run.error ?? run.model ?? ""}
                onClick={() => void show(run.file)}
              >
                <span>{whenLabel(run.finishedAt ?? run.startedAt)}</span>
                <span
                  className={`pill ${run.status === "ok" ? "ok" : "failed"}`}
                >
                  {run.status === "ok" ? "Succeeded" : "Failed"}
                  {run.late ? " · late" : ""}
                </span>
                <span>{took(run)}</span>
                <span>{run.turns ?? "–"}</span>
                <span>
                  {run.tokens === undefined ? "–" : compact(run.tokens)}
                </span>
                <span>
                  {run.costUsd === undefined
                    ? "–"
                    : run.costUsd === null
                      ? "?"
                      : usd(run.costUsd)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {runs && runs.length > SHOWN && (
        <button
          type="button"
          className="link-button"
          onClick={() => setAll((a) => !a)}
        >
          {all ? "Show fewer" : `Show all ${runs.length}`}
        </button>
      )}
      {open && <RunDialog run={open} onClose={() => setOpen(undefined)} />}
    </section>
  );
};

export default RunsPanel;
