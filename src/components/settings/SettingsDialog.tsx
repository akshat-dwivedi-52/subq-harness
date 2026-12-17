"use client";

import { X } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "@/styles/projects.css";
import "@/styles/system-prompt.css";
import PermissionsPanel from "./PermissionsPanel";
import SystemPromptPanel from "./SystemPromptPanel";
import { useModal } from "./useModal";

type Tab = "prompt" | "permissions";
const TABS: { id: Tab; label: string }[] = [
  { id: "prompt", label: "System prompt" },
  { id: "permissions", label: "Permissions" },
];

/**
 * The settings card, opened from the gear in the rail: one tab for the Main Agent's system prompt, one for the commands that run without asking. Both tabs stay mounted, so an edit that is
 * not saved yet is still there when you come back to the tab, and closing with unsaved edits in either one asks first.
 */
const SettingsDialog = ({ onClose }: { onClose: () => void }) => {
  const [tab, setTab] = useState<Tab>("prompt");
  const [dirty, setDirty] = useState<Record<Tab, boolean>>({
    prompt: false,
    permissions: false,
  });
  const [asking, setAsking] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const base = useId();
  const anyDirty = dirty.prompt || dirty.permissions;

  const requestClose = useCallback(() => {
    if (asking) setAsking(false);
    else if (anyDirty) setAsking(true);
    else onClose();
  }, [asking, anyDirty, onClose]);
  useModal(dialog, requestClose);

  const dirtyPrompt = useCallback(
    (d: boolean) => setDirty((s) => (s.prompt === d ? s : { ...s, prompt: d })),
    [],
  );
  const dirtyPermissions = useCallback(
    (d: boolean) =>
      setDirty((s) => (s.permissions === d ? s : { ...s, permissions: d })),
    [],
  );
  const ids = (t: Tab) => ({
    tab: `${base}-tab-${t}`,
    panel: `${base}-panel-${t}`,
  });

  // Left and Right move between the tabs, as a tab list does.
  const onTabKey = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = tab === "prompt" ? "permissions" : "prompt";
    setTab(next);
    document.getElementById(ids(next).tab)?.focus();
  };

  return createPortal(
    <div className="proj-backdrop">
      {/* a click outside the card closes it, as Escape does (a real button, so it is not a click on a bare element) */}
      <button
        type="button"
        className="proj-scrim"
        aria-label="Close"
        tabIndex={-1}
        onClick={requestClose}
      />
      <div
        ref={dialog}
        className="proj-dialog sp-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="proj-dialog-head">
          <h2 id={titleId}>Settings</h2>
          <button
            type="button"
            className="proj-x"
            aria-label="Close"
            onClick={requestClose}
          >
            <X size={16} />
          </button>
        </div>
        <div
          className="sp-tabs"
          role="tablist"
          aria-label="Settings"
          onKeyDown={onTabKey}
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={ids(t.id).tab}
              aria-selected={tab === t.id}
              aria-controls={ids(t.id).panel}
              tabIndex={tab === t.id ? 0 : -1}
              className="sp-tab"
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {dirty[t.id] && (
                <span
                  className="sp-dot"
                  role="img"
                  aria-label="unsaved changes"
                />
              )}
            </button>
          ))}
        </div>

        {asking && (
          <div className="sp-confirm" role="alert">
            <span>You have changes that are not saved.</span>
            <div className="proj-buttons">
              <button
                type="button"
                className="proj-btn"
                onClick={() => setAsking(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="proj-btn danger"
                onClick={onClose}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        <SystemPromptPanel
          active={tab === "prompt"}
          panelId={ids("prompt").panel}
          tabId={ids("prompt").tab}
          onDirty={dirtyPrompt}
          onClose={requestClose}
        />
        <PermissionsPanel
          active={tab === "permissions"}
          panelId={ids("permissions").panel}
          tabId={ids("permissions").tab}
          onDirty={dirtyPermissions}
          onClose={requestClose}
        />
      </div>
    </div>,
    document.body,
  );
};

export default SettingsDialog;
