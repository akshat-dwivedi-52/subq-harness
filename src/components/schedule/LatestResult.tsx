"use client";

import { useEffect, useState } from "react";
import type { RunDetail, ScheduledAction } from "@/lib/schedule";
import { friendlyWhen } from "@/lib/schedule-form";
import { api } from "./api";
import RunDialog from "./RunDialog";

/**
 * The newest result of an action, right on its page: a few lines of it and a button for the rest. This is what most people come here for, so it comes before any setting.
 * It is read again whenever the action's last run changes.
 */
const LatestResult = ({
  action,
  now,
}: {
  action: ScheduledAction;
  now: Date;
}) => {
  const [run, setRun] = useState<RunDetail | undefined>();
  const [open, setOpen] = useState(false);
  // The run's file name inside the action's folder (the record keeps `<id>/<name>.md`).
  const file = action.lastRun?.file.split("/").pop();

  useEffect(() => {
    if (!file) {
      setRun(undefined);
      return;
    }
    let cancelled = false;
    api
      .show(action.id, file)
      .then((r) => {
        if (!cancelled) setRun(r.run);
      })
      .catch(() => {
        if (!cancelled) setRun(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [action.id, file]);

  if (!action.lastRun)
    return (
      <p className="latest none">
        No result yet. Press “Run now” to see what it makes, or wait for its
        first run.
      </p>
    );

  const failed = action.lastRun.status !== "ok";
  const text = run?.body.trim();
  return (
    <div className={`latest${failed ? " failed" : ""}`}>
      <p className="latest-head">
        <span>Latest result</span>
        <span className="muted">
          {friendlyWhen(action.lastRun.deliveredAt, now)}
          {failed ? " · it failed" : ""}
          {action.lastRun.late ? " · late" : ""}
        </span>
      </p>
      {failed && run?.header.error && (
        <p className="latest-error">{run.header.error}</p>
      )}
      {text ? (
        <p className="latest-text">{text}</p>
      ) : (
        !failed && <p className="muted">{run ? "It saved no text." : "…"}</p>
      )}
      {run && (
        <button
          type="button"
          className="link-button"
          onClick={() => setOpen(true)}
        >
          Read the full result and details
        </button>
      )}
      {open && run && <RunDialog run={run} onClose={() => setOpen(false)} />}
    </div>
  );
};

export default LatestResult;
