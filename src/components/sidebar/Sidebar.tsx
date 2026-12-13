"use client";

import "@/styles/sidebar.css";
import { Folder, Plus, Search, Trash2, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { groupChats } from "@/lib/chats";
import type { Project } from "@/lib/projects";
import "@/styles/projects.css";
import Brand from "../Brand";
import AgentIcon from "../chat/AgentIcon";
import { useChat } from "../chat/ChatProvider";
import { useStartChat } from "../chat/useStartChat";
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
          <Folder size={14} strokeWidth={1.75} />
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
  // `Date.now()` is read when the list changes, not on every render.
  const groups = groupChats(shown, chatsReady ? Date.now() : 0);
  const activeProject = projectId
    ? projects.find((p) => p.id === projectId)
    : undefined;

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

        <section className="side-projects" aria-label="Projects">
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
            <li className="proj-row">
              <button
                type="button"
                className="proj-select"
                aria-pressed={projectId === null}
                title="Agentic chats outside any project: web, deep research, and sub-agents without local file access"
                onClick={() => choose(null)}
              >
                <span className="proj-icon" aria-hidden="true">
                  <AgentIcon size={14} />
                </span>
                <span className="proj-name">Agentic Chat</span>
              </button>
            </li>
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
        </section>

        <div className="sidebar-divider" aria-hidden="true" />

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

        <footer
          className="sidebar-foot"
          title={
            activeProject
              ? `Working in ${activeProject.path}`
              : "Agentic chats outside any project have no local file or shell access"
          }
        >
          <span className="sidebar-scope">
            {activeProject ? (
              <Folder size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <AgentIcon size={13} />
            )}
            <span>
              {activeProject ? activeProject.name : "Agentic Chat · Sandboxed"}
            </span>
          </span>
          {chatsReady && (
            <span className="sidebar-count">
              {scoped.length} {scoped.length === 1 ? "chat" : "chats"}
            </span>
          )}
        </footer>
      </aside>
      {adding && <ProjectDialog onClose={() => setAdding(false)} />}
    </>
  );
};

export default Sidebar;
