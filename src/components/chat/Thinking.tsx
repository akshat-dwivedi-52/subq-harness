"use client";

import { ChevronRight, Lock } from "lucide-react";
import { useEffect, useId, useState } from "react";
import Collapsible from "./Collapsible";

/**
 * Whole seconds since `startedAt`. Ticks while `running`; once stopped it freezes at `endedAt`.
 * `undefined` when the start is unknown (a conversation restored from disk, or joined while it was already thinking, has no timing).
 */
const useElapsed = (running: boolean, startedAt?: number, endedAt?: number) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [running]);

  if (startedAt === undefined) return undefined;
  return Math.max(
    0,
    Math.floor(((running ? now : (endedAt ?? now)) - startedAt) / 1000),
  );
};

interface ThinkingProps {
  /** The reasoning text so far. */
  text: string;
  running: boolean;
  startedAt?: number;
  endedAt?: number;
  /** How long it took, when it is known from the record and not from this browser's clock (a chat opened again). */
  ms?: number;
  /** Part of the reasoning came back encrypted from SubQ and is not in `text`. */
  partHidden?: boolean;
}

/**
 * The reasoning, ported from the reference harness: a "Thinking 3s elapsed." label that becomes "Thought for 12s", a chevron, open while the model is thinking and folded away when it
 * finishes (the reader can open it again), and the text in paragraph blocks.
 */
const Thinking = ({
  text,
  running,
  startedAt,
  endedAt,
  ms,
  partHidden,
}: ThinkingProps) => {
  const elapsed = useElapsed(running, startedAt, endedAt);
  const seconds =
    elapsed ??
    (!running && ms !== undefined ? Math.floor(ms / 1000) : undefined);

  // Open while thinking, auto-collapse when it finishes. After that the reader is free to toggle it via the label.
  const [open, setOpen] = useState(running);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    setOpen(running);
  }

  const areaId = `thinking-${useId()}`;
  const summaries = text
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <div className="thinking">
      <button
        type="button"
        className={`flexbox-label${running ? "" : " ran"}${open ? " open" : ""}`}
        aria-expanded={open}
        aria-controls={areaId}
        onClick={() => setOpen((o) => !o)}
      >
        <div className={`think-label${running ? " running" : ""}`}>
          <div className="status">{running ? "Thinking" : "Thought"}</div>
          {seconds !== undefined && (
            <div className="time-count">
              {running ? `${seconds}s elapsed.` : `for ${seconds}s`}
            </div>
          )}
        </div>
        <ChevronRight className="chevron" size={16} />
      </button>

      <Collapsible open={open} id={areaId}>
        <div className="thinking-summary-area">
          {summaries.map((summary, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are only ever appended, and the same paragraph can occur twice
            <div className="summary-block" key={`${i}-${summary.slice(0, 24)}`}>
              {summary}
            </div>
          ))}
          {partHidden && (
            <div className="summary-block thinking-note">
              <Lock size={13} strokeWidth={1.75} />
              Part of the reasoning came back encrypted from SubQ and is not
              shown.
            </div>
          )}
        </div>
      </Collapsible>
    </div>
  );
};

/**
 * Reasoning SubQ returned entirely encrypted: there is nothing to open, so no chevron. Same label look as `Thinking`, with a lock.
 */
export const EncryptedThinking = ({ running }: { running: boolean }) => (
  <div
    className="thinking thinking-private"
    title="SubQ sent this reply's reasoning in encrypted form, so it cannot be shown. Whether it does depends on the exact prompt and is up to SubQ; the answer is not affected."
  >
    <Lock size={14} strokeWidth={1.75} />
    <div className={`think-label${running ? " running" : ""}`}>
      <div className="status">
        {running ? "Thinking" : "Reasoning hidden by SubQ"}
      </div>
    </div>
  </div>
);

export default Thinking;
