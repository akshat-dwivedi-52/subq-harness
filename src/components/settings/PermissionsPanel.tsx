"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { problemOf, UNREACHABLE } from "./api";

interface PermissionsState {
  allow: string[];
  builtIn: string[];
  maxEntries: number;
}

// One entry per line; blank lines and spaces around a line mean nothing.
const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * The commands that run without asking, for every project: `command(bun test)` lets any command that starts with `bun test` run. "Always allow" on a command question adds to this list, and
 * here it can be read, edited and cleared. Plain read-only commands inside the project run on their own and are not listed.
 */
const PermissionsPanel = ({
  active,
  panelId,
  tabId,
  onDirty,
  onClose,
}: {
  active: boolean;
  panelId: string;
  tabId: string;
  onDirty: (dirty: boolean) => void;
  onClose: () => void;
}) => {
  const [saved, setSaved] = useState<PermissionsState | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const countId = useId();

  const entries = lines(draft);
  const dirty = saved !== null && entries.join("\n") !== saved.allow.join("\n");
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/permissions", { cache: "no-store" });
        if (!live) return;
        if (!res.ok) {
          setError(await problemOf(res));
          return;
        }
        const state = (await res.json()) as PermissionsState;
        setSaved(state);
        setDraft(state.allow.join("\n"));
      } catch {
        if (live) setError(UNREACHABLE);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const send = async (allow: string[], done: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/permissions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allow }),
      });
      if (!res.ok) {
        setError(await problemOf(res));
        return;
      }
      const state = (await res.json()) as PermissionsState;
      setSaved(state);
      setDraft(state.allow.join("\n"));
      setNotice(done);
    } catch {
      setError(UNREACHABLE);
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  const save = () => {
    if (!busy && dirty) void send(entries, "Saved. The next command uses it.");
  };

  return (
    <div
      role="tabpanel"
      id={panelId}
      aria-labelledby={tabId}
      hidden={!active}
      className="sp-panel"
    >
      <p className="sp-lead">
        Commands that run without asking, for every project. “Always allow” on a
        command question adds to this list. Write one per line as{" "}
        <code>command(program words)</code>: <code>command(bun test)</code> lets
        any command that starts with <code>bun test</code> run.
      </p>

      <textarea
        className="sp-text mono"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setNotice(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            save();
          }
        }}
        disabled={saved === null}
        spellCheck={false}
        placeholder={
          saved
            ? "Nothing yet. Press “Always allow” on a command question."
            : ""
        }
        aria-label="Permissions"
        aria-describedby={countId}
      />

      <div className="sp-meta">
        <span>
          Plain read-only commands inside the project (ls, cat, grep, find…)
          already run on their own and are not listed. Anything that deletes or
          runs any code cannot be added.
        </span>
        <span id={countId} className="sp-count">
          {entries.length.toLocaleString("en-US")}
          {saved ? ` / ${saved.maxEntries}` : ""}
        </span>
      </div>

      {saved && (
        <details className="sp-built">
          <summary>Built in, no need to list ({saved.builtIn.length})</summary>
          <p>{saved.builtIn.join(", ")}</p>
        </details>
      )}

      {error && (
        <p className="proj-error" role="alert">
          {error}
        </p>
      )}
      {notice && !error && <p className="sp-notice">{notice}</p>}

      {asking ? (
        <div key="ask" className="sp-confirm" role="alert">
          <span>
            Remove all {saved?.allow.length} permissions? Those commands ask
            again.
          </span>
          <div className="proj-buttons">
            <button
              type="button"
              className="proj-btn"
              onClick={() => setAsking(false)}
            >
              Keep them
            </button>
            <button
              type="button"
              className="proj-btn danger"
              disabled={busy}
              onClick={() => void send([], "All permissions removed.")}
            >
              Remove all
            </button>
          </div>
        </div>
      ) : (
        <div key="foot" className="proj-foot">
          <button
            type="button"
            className="sp-reset"
            disabled={busy || !saved || saved.allow.length === 0}
            onClick={() => setAsking(true)}
          >
            <Trash2 size={14} aria-hidden="true" />
            Remove all permissions
          </button>
          <div className="proj-buttons">
            <button type="button" className="proj-btn" onClick={onClose}>
              {dirty ? "Cancel" : "Close"}
            </button>
            <button
              type="button"
              className="proj-btn primary"
              disabled={busy || !dirty}
              onClick={save}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default PermissionsPanel;
