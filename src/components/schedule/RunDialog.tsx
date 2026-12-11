"use client";

import { compact, duration, usd } from "@/lib/format";
import type { RunDetail } from "@/lib/schedule";
import { momentOf, whenLabel } from "@/lib/schedule-form";
import Markdown from "../chat/Markdown";
import Dialog from "./Dialog";

// The facts of a run from its header, as label / value pairs; only the ones the run has.
function facts(header: Record<string, string>): [string, string][] {
  const out: [string, string][] = [];
  const started = momentOf(header.startedAt);
  const finished = momentOf(header.finishedAt);
  if (started) out.push(["Started", whenLabel(header.startedAt)]);
  if (started && finished)
    out.push(["Took", duration(finished.getTime() - started.getTime())]);
  if (header.deliverAt)
    out.push(["Delivery time", whenLabel(header.deliverAt)]);
  if (header.late === "true")
    out.push(["Late", "finished after its delivery time"]);
  if (header.model) out.push(["Model", header.model]);
  if (header.turns) out.push(["Model calls", header.turns]);
  if (header.tokens) out.push(["Tokens", compact(Number(header.tokens))]);
  if (header.cacheHitRate)
    out.push(["Cache", `${Math.round(Number(header.cacheHitRate) * 100)}%`]);
  if (header.costUsd)
    out.push([
      "Cost",
      header.costUsd === "unknown" ? "unknown" : usd(Number(header.costUsd)),
    ]);
  return out;
}

/** One run in full: how it ended, its facts, the result (formatted), and the system prompt and task it was built from. */
const RunDialog = ({
  run,
  onClose,
}: {
  run: RunDetail;
  onClose: () => void;
}) => {
  const failed = run.header.status !== "ok";
  return (
    <Dialog title={run.name} onClose={onClose} wide>
      <div className="run-detail">
        <p className={`run-status ${failed ? "failed" : "ok"}`}>
          {failed ? "This run failed" : "This run finished"}
          {run.header.finishedAt && ` · ${whenLabel(run.header.finishedAt)}`}
        </p>

        {run.header.error && (
          <p className="run-error" role="alert">
            {run.header.error}
          </p>
        )}

        <dl className="run-facts">
          {facts(run.header).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        {run.body.trim() ? (
          <div className="run-result">
            <Markdown text={run.body} streaming={false} />
          </div>
        ) : (
          <p className="empty-note">This run saved no result text.</p>
        )}

        {run.definition && (
          <details className="run-definition">
            <summary>What this run was built from</summary>
            <h4>System prompt</h4>
            <pre>{run.definition.instructions}</pre>
            <h4>Task</h4>
            <pre>{run.definition.task}</pre>
            {run.definition.tools.length > 0 && (
              <>
                <h4>Tools</h4>
                <p>{run.definition.tools.join(", ")}</p>
              </>
            )}
          </details>
        )}
      </div>
    </Dialog>
  );
};

export default RunDialog;
