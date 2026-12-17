"use client";

import { ArrowUp, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Browse } from "@/lib/projects";
import "@/styles/projects.css";
import { useChat } from "../chat/ChatProvider";
import FolderIcon from "../FolderIcon";

/**
 * "Add a project": a folder of this computer the Main Agent may read and change. A browser cannot hand a page a real path, so the folders are listed by the server: click through to the
 * one you want (or type or paste its path), then use it. The chosen folder becomes the selected project, in a new blank chat.
 */
const ProjectDialog = ({ onClose }: { onClose: () => void }) => {
  const { addProject, setProject } = useChat();
  const [view, setView] = useState<Browse | null>(null);
  const [path, setPath] = useState("");
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const here = useRef<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  const go = useCallback(
    async (target?: string) => {
      const params = new URLSearchParams();
      if (target) params.set("path", target);
      if (hidden) params.set("hidden", "1");
      try {
        const res = await fetch(`/api/projects/browse?${params}`, {
          cache: "no-store",
        });
        const body = (await res.json()) as Browse & { error?: string };
        if (!res.ok) {
          setError(body.error ?? `The server answered ${res.status}.`);
          return;
        }
        here.current = body.path;
        setView(body);
        setPath(body.path);
        setError(null);
      } catch {
        setError("Could not reach the server. Is it still running?");
      }
    },
    [hidden],
  );

  // The home folder to begin with, and the same folder again when "hidden folders" is switched.
  useEffect(() => {
    void go(here.current);
  }, [go]);
  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    input.current?.focus();
    return () => {
      previous?.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialog.current) return;
      const focusable = Array.from(
        dialog.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const choose = async () => {
    setBusy(true);
    const result = await addProject(path);
    setBusy(false);
    if (result.error || !result.project) {
      setError(result.error ?? "Could not add that folder.");
      return;
    }
    setProject(result.project.id);
    onClose();
  };

  return createPortal(
    <div className="proj-backdrop">
      {/* a click outside the dialog closes it, as Escape does (a real button, so it is not a click on a bare element) */}
      <button
        type="button"
        className="proj-scrim"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={dialog}
        className="proj-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Add a project"
      >
        <div className="proj-dialog-head">
          <div>
            <h2>Add a project</h2>
            <p>
              A folder on this computer. The agent can read and change
              everything inside it, and nothing outside it.
            </p>
          </div>
          <button
            type="button"
            className="proj-x"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <form
          className="proj-path"
          onSubmit={(event) => {
            event.preventDefault();
            void go(path);
          }}
        >
          <input
            ref={input}
            value={path}
            onChange={(event) => setPath(event.target.value)}
            spellCheck={false}
            aria-label="Folder path"
            placeholder="/home/you/code/my-project"
          />
        </form>

        <ul className="proj-folders" aria-label="Folders">
          {view?.parent && (
            <li>
              <button type="button" onClick={() => void go(view.parent ?? "")}>
                <ArrowUp size={16} aria-hidden="true" />
                <span>Up one folder</span>
              </button>
            </li>
          )}
          {view?.folders.map((folder) => (
            <li key={folder.path}>
              <button type="button" onClick={() => void go(folder.path)}>
                <FolderIcon size={16} />
                <span>{folder.name}</span>
              </button>
            </li>
          ))}
          {view && view.folders.length === 0 && (
            <li className="proj-none">No folders in here.</li>
          )}
          {view?.truncated && (
            <li className="proj-none">
              Only the first folders are shown: type the path above.
            </li>
          )}
        </ul>

        {error && (
          <p className="proj-error" role="alert">
            {error}
          </p>
        )}

        <div className="proj-foot">
          <label className="proj-hidden">
            <input
              type="checkbox"
              checked={hidden}
              onChange={(event) => setHidden(event.target.checked)}
            />
            Show hidden folders
          </label>
          <div className="proj-buttons">
            <button type="button" className="proj-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="proj-btn primary"
              disabled={busy || path.trim() === ""}
              onClick={() => void choose()}
            >
              Use this folder
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default ProjectDialog;
