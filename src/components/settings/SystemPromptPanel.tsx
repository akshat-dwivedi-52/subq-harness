"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { normalizePrompt, type PromptState } from "@/lib/system-prompt";
import { problemOf, UNREACHABLE } from "./api";

/**
 * The Main Agent's system prompt: read it, change it, save it. The default is the file SYSTEM-PROMPT.md and is never written from here; a prompt of your own is saved apart, and "Reset to
 * default system prompt" deletes it. A save counts from the next message of every chat, open ones too.
 */
const SystemPromptPanel = ({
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
  const [saved, setSaved] = useState<PromptState | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const placed = useRef(false);
  const countId = useId();

  const clean = normalizePrompt(draft);
  const dirty = saved !== null && clean !== saved.text;
  const over = saved !== null && clean.length > saved.maxChars;
  const empty = clean === "";
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  // The prompt in use, once, when the card opens.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/system-prompt", { cache: "no-store" });
        if (!live) return;
        if (!res.ok) {
          setError(await problemOf(res));
          return;
        }
        const state = (await res.json()) as PromptState;
        setSaved(state);
        setDraft(state.text);
      } catch {
        if (live) setError(UNREACHABLE);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  // When the card opens, the cursor goes into the text, at the TOP: setting the text leaves the caret at its END and focusing scrolls to the caret, but the card is opened to READ the prompt.
  // Only then: moving between the tabs with the arrow keys must leave the focus on the tab, and after a save the person's own place in the text must stay.
  const loaded = saved !== null;
  useEffect(() => {
    const el = field.current;
    if (!active || !loaded || !el || placed.current) return;
    placed.current = true;
    el.focus();
    el.setSelectionRange(0, 0);
    el.scrollTop = 0;
  }, [active, loaded]);

  const apply = (state: PromptState, message: string | null) => {
    setSaved(state);
    setDraft(state.text);
    setNotice(message);
    setError(null);
    setAsking(false);
  };

  const save = async () => {
    if (busy || !dirty || empty || over) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/system-prompt", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: draft }),
      });
      if (!res.ok) {
        setError(await problemOf(res));
        return;
      }
      const state = (await res.json()) as PromptState;
      apply(
        state,
        state.custom
          ? "Saved. The next message in any chat uses it."
          : "That is the default prompt's own text, so the default stays in use.",
      );
    } catch {
      setError(UNREACHABLE);
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/system-prompt", { method: "DELETE" });
      if (!res.ok) {
        setError(await problemOf(res));
        setAsking(false);
        return;
      }
      apply(
        (await res.json()) as PromptState,
        "Back to the default prompt. The next message in any chat uses it.",
      );
    } catch {
      setError(UNREACHABLE);
      setAsking(false);
    } finally {
      setBusy(false);
    }
  };

  // With your own prompt saved, going back deletes it, so that asks. On the default there is nothing saved to lose: it only puts the text back.
  const wantsReset = () => {
    if (saved?.custom) setAsking(true);
    else if (saved) {
      setDraft(saved.text);
      setNotice(null);
      setError(null);
    }
  };
  const canReset = !busy && saved !== null && (saved.custom || dirty);

  return (
    <div
      role="tabpanel"
      id={panelId}
      aria-labelledby={tabId}
      hidden={!active}
      className="sp-panel"
    >
      <p className="sp-lead">
        What the Main Agent is told at the start of every chat. A change applies
        to its next message, in every chat, open ones too.
      </p>
      <p className="sp-status" role="status" data-custom={saved?.custom}>
        {saved === null
          ? "Loading…"
          : saved.custom
            ? "Your own prompt is in use. SYSTEM-PROMPT.md, the default, is unchanged."
            : "The default prompt is in use (SYSTEM-PROMPT.md)."}
      </p>

      <textarea
        ref={field}
        className="sp-text"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setNotice(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void save();
          }
        }}
        disabled={saved === null}
        spellCheck={false}
        aria-label="System prompt"
        aria-describedby={countId}
        aria-invalid={over || empty ? true : undefined}
      />

      <div className="sp-meta">
        <span>
          Keep it short: SubQ decides whether to show its reasoning from the
          exact wording.
        </span>
        <span id={countId} className={over ? "sp-count over" : "sp-count"}>
          {clean.length.toLocaleString("en-US")}
          {saved ? ` / ${saved.maxChars.toLocaleString("en-US")}` : ""}
        </span>
      </div>

      {saved?.problem && (
        <p className="proj-error" role="alert">
          {saved.problem}
        </p>
      )}
      {error && (
        <p className="proj-error" role="alert">
          {error}
        </p>
      )}
      {notice && !error && <p className="sp-notice">{notice}</p>}

      {asking ? (
        <div key="ask" className="sp-confirm" role="alert">
          <span>Delete your own prompt and use SYSTEM-PROMPT.md again?</span>
          <div className="proj-buttons">
            <button
              type="button"
              className="proj-btn"
              onClick={() => setAsking(false)}
            >
              Keep it
            </button>
            <button
              type="button"
              className="proj-btn danger"
              disabled={busy}
              onClick={() => void reset()}
            >
              Reset
            </button>
          </div>
        </div>
      ) : (
        <div key="foot" className="proj-foot">
          <button
            type="button"
            className="sp-reset"
            disabled={!canReset}
            onClick={wantsReset}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Reset to default system prompt
          </button>
          <div className="proj-buttons">
            <button type="button" className="proj-btn" onClick={onClose}>
              {dirty ? "Cancel" : "Close"}
            </button>
            <button
              type="button"
              className="proj-btn primary"
              disabled={busy || !dirty || empty || over}
              onClick={() => void save()}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default SystemPromptPanel;
