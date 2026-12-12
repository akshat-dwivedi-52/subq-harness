"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RunDetail, ScheduledAction } from "@/lib/schedule";
import { friendlyWhen } from "@/lib/schedule-form";
import Markdown from "../chat/Markdown";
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
  // The result is shown to a fixed height; when there is more, its end fades out and the link below opens all of it.
  const bodyRef = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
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

  const bodyText = run?.body.trim();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is the trigger: it is measured once drawn
  useLayoutEffect(() => {
    const el = bodyRef.current;
    setClipped(el !== null && el.scrollHeight > el.clientHeight + 1);
  }, [bodyText]);

  if (!action.lastRun)
    return (
      <section aria-label="Latest result">
        <div className="section-head">
          <h2>Latest result</h2>
        </div>
        <p className="latest none">
          No result yet. Press “Run now” to see what it makes, or wait for its
          first run.
        </p>
      </section>
    );

  const failed = action.lastRun.status !== "ok";
  const text = run?.body.trim();
  return (
    <section aria-label="Latest result">
      <div className="section-head">
        <h2>Latest result</h2>
        <span className="muted">
          {friendlyWhen(action.lastRun.deliveredAt, now)}
          {failed ? " · it failed" : ""}
          {action.lastRun.late ? " · late" : ""}
        </span>
      </div>
      <div className={`latest${failed ? " failed" : ""}`}>
        {failed && run?.header.error && (
          <p className="latest-error">{run.header.error}</p>
        )}
        {text ? (
          <div
            ref={bodyRef}
            className={`latest-text${clipped ? " clipped" : ""}`}
          >
            <Markdown text={text} streaming={false} />
          </div>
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
      </div>
      {open && run && <RunDialog run={run} onClose={() => setOpen(false)} />}
    </section>
  );
};

export default LatestResult;
