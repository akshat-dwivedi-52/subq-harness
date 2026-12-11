"use client";

import { useState } from "react";
import type { ScheduledAction } from "@/lib/schedule";
import { ApiError, api } from "./api";
import Dialog from "./Dialog";

/**
 * Asks before deleting an action. A run that is going is not stopped by a plain delete (the server answers 409 and says so); the dialog then offers to stop it and delete
 * anyway. Past results are deleted too unless the box is cleared (they stay on disk, but nothing in the app lists them once the action is gone).
 */
const DeleteDialog = ({
  action,
  hasRuns,
  onClose,
  onDeleted,
}: {
  action: ScheduledAction;
  hasRuns: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) => {
  const [purge, setPurge] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [running, setRunning] = useState(action.running);

  const remove = async (force: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.remove(action.id, { force, purge: purge && hasRuns });
      onDeleted();
    } catch (err) {
      // 409: a run is going and nothing was changed; ask whether to stop it.
      if (err instanceof ApiError && err.status === 409) setRunning(true);
      else setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title="Delete this action?" onClose={onClose}>
      <div className="dialog-body">
        <p>
          <strong>{action.name}</strong> will not run again.
          {running && " A run is going right now: deleting it stops that run."}
        </p>
        {hasRuns && (
          <label className="check">
            <input
              type="checkbox"
              checked={purge}
              onChange={(e) => setPurge(e.target.checked)}
            />
            <span>Also delete its past results</span>
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="dialog-foot">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={() => void remove(running)}
        >
          {running ? "Stop the run and delete" : "Delete"}
        </button>
      </footer>
    </Dialog>
  );
};

export default DeleteDialog;
