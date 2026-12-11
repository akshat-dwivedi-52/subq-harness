"use client";

import "@/styles/sidebar.css";
import { Clock8, Search } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { groupChats } from "@/lib/chats";
import { useChat } from "../chat/ChatProvider";
import ChatRow from "./ChatRow";
import SidebarToggle from "./SidebarToggle";
import {
  isNarrow,
  setSidebarOpen,
  toggleSidebar,
  useSidebarOpen,
} from "./store";

// Enough chats that finding one by name is worth a search box.
const SEARCH_FROM = 5;

/** The saved chats, pinned ones on top, grouped by day; collapsible. Wide window: it pushes the page aside. Narrow window: it opens over the page. */
const Sidebar = () => {
  const { state, chats, chatsReady, openChat } = useChat();
  const open = useSidebarOpen();
  const [query, setQuery] = useState("");
  const pathname = usePathname();
  const router = useRouter();
  const onSchedule = pathname.startsWith("/schedule");

  // Ctrl/Cmd+B opens and closes it from anywhere.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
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

  // On a narrow window the sidebar covers the page: choosing something puts it away.
  const leaveOverlay = () => {
    if (isNarrow()) setSidebarOpen(false);
  };

  return (
    <>
      <button
        type="button"
        className="sidebar-backdrop"
        aria-label="Close sidebar"
        tabIndex={-1}
        onClick={() => setSidebarOpen(false)}
      />
      <aside
        id="sidebar"
        className="sidebar"
        aria-label="Chats"
        inert={!open}
        onKeyDown={(event) => {
          if (event.key === "Escape" && isNarrow()) setSidebarOpen(false);
        }}
      >
        <div className="sidebar-head">
          <div className="brand">
            <Image
              className="logo"
              src="/subq-icon.svg"
              width={22}
              height={22}
              alt=""
            />
            <span>SubQ Harness</span>
          </div>
          <SidebarToggle placement="sidebar" />
        </div>

        {/* Where the other parts of the app live. Chats are the list below; today the only other one is the scheduled actions. */}
        <nav className="side-tabs" aria-label="Sections">
          <Link
            href="/schedule"
            className="side-tab"
            aria-current={onSchedule ? "page" : undefined}
            onClick={leaveOverlay}
          >
            <Clock8 size={20} strokeWidth={1.8} aria-hidden="true" />
            <span>Scheduled</span>
          </Link>
        </nav>

        {chats.length >= SEARCH_FROM && (
          <div className="sidebar-actions">
            <label className="side-search">
              <Search size={15} strokeWidth={1.75} aria-hidden="true" />
              <input
                type="search"
                placeholder="Search chats"
                aria-label="Search chats"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
        )}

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
