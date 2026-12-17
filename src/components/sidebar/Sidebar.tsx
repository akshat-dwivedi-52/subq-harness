"use client";

import "@/styles/sidebar.css";
import { Plus, Search, Trash2, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { groupChats } from "@/lib/chats";
import { type Project, pickProject } from "@/lib/projects";
import "@/styles/projects.css";
import Brand from "../Brand";
import { useChat } from "../chat/ChatProvider";
import { useStartChat } from "../chat/useStartChat";
import FolderIcon from "../FolderIcon";
import MaskIcon from "../MaskIcon";
import ChatRow from "./ChatRow";
import ProjectDialog from "./ProjectDialog";
import {
  isNarrow,
  leaveOverlay,
  setSidebarOpen,
  toggleSidebar,
  useSidebarOpen,
} from "./store";

// One project of the list: select it, or (after a second, explicit step) forget it. Forgetting never touches the folder.
const ProjectRow = ({
  project,
  selected,
  onSelect,
  onForget,
}: {
  project: Project;
  selected: boolean;
  onSelect: () => void;
  onForget: () => void;
}) => {
  const [confirming, setConfirming] = useState(false);
  const selectBtn = useRef<HTMLButtonElement>(null);
  const keepBtn = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (confirming) {
      keepBtn.current?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      selectBtn.current?.focus();
    }
  }, [confirming]);

  if (confirming)
    return (
      <li className="proj-confirm">
        <span title="The folder and its files are not touched">
          Remove “{project.name}”?
        </span>
        <button type="button" className="danger" onClick={onForget}>
          Remove
        </button>
        <button
          ref={keepBtn}
          type="button"
          onClick={() => {
            returnFocus.current = true;
            setConfirming(false);
          }}
        >
          Keep
        </button>
      </li>
    );
  return (
    <li className="proj-row">
      <button
        ref={selectBtn}
        type="button"
        className="proj-select"
        aria-pressed={selected}
        title={project.path}
        onClick={onSelect}
      >
        <span className="proj-icon" aria-hidden="true">
          <FolderIcon size={16} />
        </span>
        <span className="proj-name">{project.name}</span>
      </button>
      <button
        type="button"
        className="proj-forget"
        aria-label={`Remove project ${project.name}`}
        title="Remove from the list (the folder is not touched)"
        onClick={() => setConfirming(true)}
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </li>
  );
};

/** The saved chats, pinned ones on top, grouped by day; collapsible. Wide window: it pushes the page aside. Narrow window: it opens over the page. */
const Sidebar = () => {
  const {
    state,
    chats,
    chatsReady,
    openChat,
    projects,
    projectId,
    setProject,
    removeProject,
  } = useChat();
  const [adding, setAdding] = useState(false);
  // "Agentic Chat" is no project, "Agentic Project" is one: the switch is just the selected project, so it follows an opened chat, a reload and a removed project by itself.
  const mode = projectId ? "project" : "chat";
  const lastProject = useRef<string | null>(null);
  useEffect(() => {
    if (projectId) lastProject.current = projectId;
  }, [projectId]);
  const open = useSidebarOpen();
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const { startChat } = useStartChat();
  const pathname = usePathname();
  const router = useRouter();
  const onSchedule = pathname.startsWith("/schedule");

  // Ctrl/Cmd+B opens and closes it from anywhere. Escape puts it away when it is covering the page (a narrow window), wherever the focus is: the rail's button is outside the panel.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && isNarrow()) {
        setSidebarOpen(false);
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        toggleSidebar();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // The list shows the chats of the selected project (or, with none selected, the chats outside every project). A chat whose project was removed counts as outside.
  const known = new Set(projects.map((p) => p.id));
  const scoped = chats.filter(
    (chat) =>
      (chat.projectId && known.has(chat.projectId) ? chat.projectId : null) ===
      projectId,
  );
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? scoped.filter((chat) => chat.title.toLowerCase().includes(needle))
    : scoped;
  const choose = (id: string | null) => {
    setProject(id);
    // From the Scheduled page, choosing where to work goes back to the chat.
    if (onSchedule) router.push("/");
  };
  // The Project side: back to the project the person was in (or the likeliest one); with no project yet, ask for a folder, and the switch moves over once one is added.
  const goProject = () => {
    const target = pickProject(projects, chats, lastProject.current);
    if (target) choose(target);
    else setAdding(true);
  };
  // `Date.now()` is read when the list changes, not on every render.
  const groups = groupChats(shown, chatsReady ? Date.now() : 0);

  return (
    <>
      <button
        type="button"
        className="sidebar-backdrop"
        aria-label="Close sidebar"
        tabIndex={-1}
        onClick={() => setSidebarOpen(false)}
      />
      <aside id="sidebar" className="sidebar" aria-label="Chats" inert={!open}>
        {/* The brand, level with the rail's toggle, with a quick New chat button on the right. */}
        <div className="sidebar-head">
          <Brand onNavigate={leaveOverlay} />
          <button
            type="button"
            className="side-new-chat"
            aria-label="New chat"
            title="New chat"
            onClick={() => {
              startChat();
              leaveOverlay();
            }}
          >
            <MaskIcon src="/icons/new-chat.svg" size={16} />
          </button>
        </div>

        <div className="sidebar-actions">
          <div className="side-search">
            <Search
              className="side-search-icon"
              size={14}
              strokeWidth={1.85}
              aria-hidden="true"
            />
            <input
              ref={searchInput}
              id="chat-search"
              type="search"
              placeholder="Search chats…"
              aria-label="Search chats"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="side-search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setQuery("");
                  searchInput.current?.focus();
                }}
              >
                <X size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <section className="side-projects" aria-label="Chats or projects">
          {/* The switch: two equal halves on a track, a thumb slides to the chosen one (it is not animated until the page has settled, or a remembered project would slide in on every load). */}
          <fieldset
            className="side-mode"
            aria-label="Where chats work"
            data-mode={mode}
            data-animate={chatsReady ? "" : undefined}
          >
            <span className="side-mode-thumb" aria-hidden="true" />
            <button
              type="button"
              aria-pressed={mode === "chat"}
              title="Chats that are not tied to a folder: web, deep research and sub agents"
              onClick={() => choose(null)}
            >
              Agentic Chat
            </button>
            <button
              type="button"
              aria-pressed={mode === "project"}
              title="Chats that work inside a folder on this computer (every change asks first)"
              onClick={goProject}
            >
              Agentic Project
            </button>
          </fieldset>
          {mode === "project" && (
            <>
              <div className="side-projects-head">
                <h3>Projects</h3>
                <button
                  type="button"
                  className="side-projects-add"
                  aria-label="Add a project"
                  title="Add a project: a folder the agent can work in"
                  onClick={() => setAdding(true)}
                >
                  <Plus size={14} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
              <ul>
                {projects.map((project) => (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    selected={project.id === projectId}
                    onSelect={() => choose(project.id)}
                    onForget={() => void removeProject(project.id)}
                  />
                ))}
              </ul>
            </>
          )}
        </section>

        <nav className="chat-scroll" aria-label="Saved chats">
          {!chatsReady && (
            <div className="chat-skeleton" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </div>
          )}

          {chatsReady && scoped.length === 0 && (
            <p className="chat-empty">
              {projectId
                ? "No chats in this project yet. Start one and it will show up here."
                : "No saved chats yet. Your conversations will show up here."}
            </p>
          )}
          {chatsReady && scoped.length > 0 && shown.length === 0 && (
            <p className="chat-empty">No chats match “{query.trim()}”.</p>
          )}

          {groups.map((group) => (
            <section className="chat-group" key={group.key}>
              <h3>{group.label}</h3>
              <ul>
                {group.chats.map((chat) => (
                  <ChatRow
                    key={chat.id}
                    chat={chat}
                    active={!onSchedule && chat.id === state.conversationId}
                    onOpen={(id) => {
                      openChat(id);
                      // From the Scheduled page, choosing a chat goes back to the chat.
                      if (onSchedule) router.push("/");
                      leaveOverlay();
                    }}
                  />
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </aside>
      {adding && <ProjectDialog onClose={() => setAdding(false)} />}
    </>
  );
};

export default Sidebar;
