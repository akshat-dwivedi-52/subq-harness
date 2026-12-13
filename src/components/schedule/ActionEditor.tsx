"use client";

import { CirclePlay, SkipForward, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { PoolTool, RunSummary, ScheduledAction } from "@/lib/schedule";
import {
  actionSchedule,
  buildPatch,
  formFromAction,
  formsEqual,
  friendlyWhen,
  momentOf,
  scheduleSentence,
  untilLabel,
  validateForm,
  whenLabel,
} from "@/lib/schedule-form";
import { AdvancedFields, WhatFields, WhenFields } from "./ActionFields";
import { api } from "./api";
import DeleteDialog from "./DeleteDialog";
import Disclosure from "./Disclosure";
import LatestResult from "./LatestResult";
import RunsPanel from "./RunsPanel";
import StateBadge, { stateOf } from "./StateBadge";

/**
 * One action: what it is doing, buttons for what can be done now (run it, skip a missed run, delete), every setting as an editable form, and its run history.
 * Edits are held in the form until “Save changes”; only what changed is sent. If the action changes on the server meanwhile (a run finishes, the Main Agent edits it in a chat)
 * and there is nothing unsaved, the form follows it; if there is something unsaved, the form is left alone.
 */
const ActionEditor = ({
  action,
  tools,
  now,
  onChanged,
  onDeleted,
}: {
  action: ScheduledAction;
  tools: PoolTool[];
  now: Date;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}) => {
  const fresh = formFromAction(action, now);
  const freshKey = JSON.stringify(fresh);
  const [base, setBase] = useState(fresh);
  const [form, setForm] = useState(fresh);
  const [seen, setSeen] = useState(freshKey);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState<"save" | "run" | "skip" | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | undefined>();
  const [deleting, setDeleting] = useState(false);
  const [lastRuns, setLastRuns] = useState<RunSummary[] | undefined>();

  const dirty = !formsEqual(base, form);
  // The action changed on the server: show it, unless the form has unsaved edits (then keep editing against the user's base until Save or Discard).
  if (seen !== freshKey && !dirty) {
    setSeen(freshKey);
    setBase(fresh);
    setForm(fresh);
  }

  // Whether it has any past results decides if the delete dialog offers to delete them.
  useEffect(() => {
    let cancelled = false;
    api
      .runs(action.id)
      .then((r) => {
        if (!cancelled) setLastRuns(r.runs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [action.id]);

  const state = stateOf(action);
  const errors = attempted
    ? validateForm(form, { kind: "edit", original: action, base }, now)
    : {};
  // The SDK refuses schedule changes while a run is going.
  const scheduleLocked = state === "running";

  const guard = async (
    what: "save" | "run" | "skip",
    work: () => Promise<void>,
  ) => {
    setBusy(what);
    setError(undefined);
    setSaved(undefined);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(undefined);
    }
  };

  const save = () =>
    guard("save", async () => {
      setAttempted(true);
      if (
        Object.keys(
          validateForm(form, { kind: "edit", original: action, base }, now),
        ).length > 0
      )
        return;
      const { patch, changed } = buildPatch(base, form, now);
      if (changed.length === 0) return;
      const { action: next } = await api.update(action.id, patch);
      const after = formFromAction(next, now);
      setBase(after);
      setForm(after);
      setSeen(JSON.stringify(after));
      setAttempted(false);
      setSaved(`Saved: ${changed.join(", ")}.`);
      await onChanged();
    });

  const change = (c: Partial<typeof form>) => {
    setSaved(undefined);
    setForm((f) => ({ ...f, ...c }));
  };

  const discard = () => {
    setBase(fresh);
    setForm(fresh);
    setSeen(freshKey);
    setAttempted(false);
    setError(undefined);
  };

  return (
    <div className="detail">
      <header className="detail-head">
        <div>
          <h1>{action.name}</h1>
          <p className="detail-sub">
            <StateBadge action={action} />
            <span>{actionSchedule(action, now)}</span>
          </p>
        </div>
        <div className="detail-actions">
          <button
            type="button"
            className="btn"
            disabled={busy !== undefined || state === "running"}
            onClick={() =>
              void guard("run", async () => {
                await api.run(action.id);
                await onChanged();
              })
            }
          >
            <CirclePlay size={15} strokeWidth={1.75} />
            Run now
          </button>
          <button
            type="button"
            className="btn danger-ghost"
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={15} strokeWidth={1.75} />
            Delete
          </button>
        </div>
      </header>

      {state === "missed" && (
        <div className="notice-bar warn" role="status">
          <p>
            <strong>Missed.</strong> The app was not running at the delivery
            time ({whenLabel(action.nextDeliverAt)}). Run it now, or skip it and
            wait for the next time.
          </p>
          <button
            type="button"
            className="btn"
            disabled={busy !== undefined}
            onClick={() =>
              void guard("skip", async () => {
                await api.skip(action.id);
                await onChanged();
              })
            }
          >
            <SkipForward size={15} strokeWidth={1.75} />
            Skip
          </button>
        </div>
      )}

      <section aria-label="Overview">
        <dl className="facts">
          <div>
            <dt>Next run</dt>
            <dd>
              {state === "running" ? (
                <>
                  Running now
                  <span className="muted">
                    {" "}
                    · started{" "}
                    {friendlyWhen(action.current?.cookStartedAt, now, {
                      inSentence: true,
                    })}
                  </span>
                </>
              ) : state === "done" ? (
                <span className="muted">
                  None: it ran once, as planned. Change its time below to
                  schedule it again.
                </span>
              ) : state === "missed" ? (
                <>
                  Was due{" "}
                  {friendlyWhen(action.nextDeliverAt, now, {
                    inSentence: true,
                  })}
                </>
              ) : (
                <>
                  {friendlyWhen(action.nextDeliverAt, now)}
                  {momentOf(action.nextDeliverAt) && (
                    <span className="muted">
                      {" "}
                      ·{" "}
                      {untilLabel(
                        (momentOf(action.nextDeliverAt)?.getTime() ?? 0) -
                          now.getTime(),
                      )}
                    </span>
                  )}
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Last run</dt>
            <dd>
              {action.lastRun ? (
                <>
                  {friendlyWhen(action.lastRun.deliveredAt, now)}
                  <span
                    className={`muted${action.lastRun.status === "ok" ? "" : " bad"}`}
                  >
                    {" "}
                    · {action.lastRun.status === "ok" ? "Succeeded" : "Failed"}
                    {action.lastRun.late ? " · late" : ""}
                  </span>
                </>
              ) : (
                <span className="muted">Never run</span>
              )}
            </dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{friendlyWhen(action.createdAt, now)}</dd>
          </div>
          <div>
            <dt>ID</dt>
            <dd>
              <code>{action.id}</code>
            </dd>
          </div>
        </dl>
      </section>

      <LatestResult action={action} now={now} />

      <section aria-label="Settings">
        <div className="section-head">
          <h2>Settings</h2>
        </div>
        {scheduleLocked && (
          <p className="field-hint">
            A run is going, so the time settings are locked until it finishes.
          </p>
        )}
        <div className="sections">
          <Disclosure
            title="What it does"
            summary={form.task.trim().slice(0, 70) || "—"}
            open={Boolean(errors.name || errors.task || errors.instructions)}
          >
            <WhatFields form={form} onChange={change} errors={errors} showAll />
          </Disclosure>
          <Disclosure
            title="When"
            summary={scheduleSentence(form, now)}
            open={Boolean(errors.deliver || errors.every)}
          >
            <WhenFields
              form={form}
              onChange={change}
              errors={errors}
              now={now}
              locked={scheduleLocked}
            />
          </Disclosure>
          <Disclosure
            title="Advanced"
            summary="head start, tools, retries, time limit…"
            open={Boolean(
              errors.lead || errors.retries || errors.limit || errors.onMissed,
            )}
          >
            <AdvancedFields
              form={form}
              onChange={change}
              errors={errors}
              tools={tools}
              mode="edit"
              locked={scheduleLocked}
              showPrompt={false}
            />
          </Disclosure>
        </div>
      </section>

      <footer
        className={`detail-foot sticky${dirty || error || saved ? " show" : ""}`}
      >
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {saved && !dirty && <p className="form-ok">{saved}</p>}
        {dirty && (
          <>
            <button
              type="button"
              className="btn"
              onClick={discard}
              disabled={busy === "save"}
            >
              Discard
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void save()}
              disabled={busy === "save"}
            >
              {busy === "save" ? "Saving…" : "Save changes"}
            </button>
          </>
        )}
      </footer>

      <RunsPanel action={action} />

      {deleting && (
        <DeleteDialog
          action={action}
          hasRuns={(lastRuns?.length ?? 0) > 0 || action.lastRun !== undefined}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false);
            void onChanged();
            onDeleted();
          }}
        />
      )}
    </div>
  );
};

export default ActionEditor;
