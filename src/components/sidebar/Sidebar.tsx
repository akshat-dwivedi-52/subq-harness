"use client";

import "@/styles/sidebar.css";
import { Folder, MessageSquare, Plus, Search, Trash2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { groupChats } from "@/lib/chats";
import type { Project } from "@/lib/projects";
import "@/styles/projects.css";
import Brand from "../Brand";
import { useChat } from "../chat/ChatProvider";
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
  if (confirming)
    return (
      <li className="proj-confirm">
        <span title="The folder and its files are not touched">
          Remove “{project.name}”?
        </span>
        <button type="button" className="danger" onClick={onForget}>
          Remove
        </button>
        <button type="button" onClick={() => setConfirming(false)}>
          Keep
        </button>
      </li>
    );
  return (
    <li className="proj-row">
      <button
        type="button"
        className="proj-select"
        aria-pressed={selected}
        title={project.path}
        onClick={onSelect}
      >
        <Folder size={16} aria-hidden="true" />
        <span>{project.name}</span>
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
        {/* The brand, level with the rail's toggle; it is a link to the blank main page. New chat, Search and Scheduled are in the rail. */}
        <div className="sidebar-head">
          <Brand onNavigate={leaveOverlay} />
        </div>

        <div className="sidebar-actions">
          <label className="side-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              id="chat-search"
              type="search"
              placeholder="Search chats"
              aria-label="Search chats"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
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
              <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <ul>
            <li className="proj-row">
              <button
                type="button"
                className="proj-select"
                aria-pressed={projectId === null}
                title="Chats that are not in a project: no access to your files"
                onClick={() => choose(null)}
              >
                <MessageSquare size={16} aria-hidden="true" />
                <span>No project</span>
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
