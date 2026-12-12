"use client";

import "@/styles/sidebar.css";
import { Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { groupChats } from "@/lib/chats";
import Brand from "../Brand";
import { useChat } from "../chat/ChatProvider";
import ChatRow from "./ChatRow";
import {
  isNarrow,
  leaveOverlay,
  setSidebarOpen,
  toggleSidebar,
  useSidebarOpen,
} from "./store";

/** The saved chats, pinned ones on top, grouped by day; collapsible. Wide window: it pushes the page aside. Narrow window: it opens over the page. */
const Sidebar = () => {
  const { state, chats, chatsReady, openChat } = useChat();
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

  const needle = query.trim().toLowerCase();
  const shown = needle
    ? chats.filter((chat) => chat.title.toLowerCase().includes(needle))
    : chats;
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

        <nav className="chat-scroll" aria-label="Saved chats">
          {!chatsReady && (
            <div className="chat-skeleton" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </div>
          )}

          {chatsReady && chats.length === 0 && (
            <p className="chat-empty">
              No saved chats yet. Your conversations will show up here.
            </p>
          )}
          {chatsReady && chats.length > 0 && shown.length === 0 && (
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
    </>
  );
};

export default Sidebar;
