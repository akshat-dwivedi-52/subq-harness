"use client";

import { Clock8, Search, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { isPlainClick, useStartChat } from "./chat/useStartChat";
import MaskIcon from "./MaskIcon";
import SettingsDialog from "./settings/SettingsDialog";
import SidebarToggle from "./sidebar/SidebarToggle";
import { leaveOverlay, openSidebarSearch } from "./sidebar/store";
import ThemeToggle from "./ThemeToggle";

/**
 * The slim bar down the left edge, always there (the reference app's "fixed left bar"): the sidebar toggle first, so it never moves, then New chat, a search of the saved chats, the
 * Scheduled page, and at the bottom Settings (a gear: the system prompt and the permissions) and the theme switch. Icons only, each with a label on hover; the panel with the chats opens beside it.
 */
const Rail = () => {
  const { startChat } = useStartChat();
  const pathname = usePathname();
  const onSchedule = pathname.startsWith("/schedule");
  const onChat = !onSchedule;
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <nav className="rail" aria-label="Main">
      <div className="rail-group">
        <SidebarToggle />
        <Link
          href="/"
          className="rail-btn"
          aria-label="New chat"
          aria-current={onChat ? "page" : undefined}
          data-tooltip="New chat"
          onClick={(event) => {
            if (!isPlainClick(event)) return;
            event.preventDefault();
            startChat();
            leaveOverlay();
          }}
        >
          <MaskIcon src="/icons/new-chat.svg" />
        </Link>
        <button
          type="button"
          className="rail-btn"
          aria-label="Search chats"
          data-tooltip="Search chats"
          onClick={openSidebarSearch}
        >
          <Search size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <Link
          href="/schedule"
          className="rail-btn"
          aria-label="Scheduled"
          data-tooltip="Scheduled"
          aria-current={onSchedule ? "page" : undefined}
          onClick={leaveOverlay}
        >
          <Clock8 size={20} strokeWidth={1.75} aria-hidden="true" />
        </Link>
      </div>
      <div className="rail-group">
        <button
          type="button"
          className="rail-btn"
          aria-label="Settings"
          aria-haspopup="dialog"
          data-tooltip="Settings"
          onClick={() => {
            leaveOverlay();
            setSettingsOpen(true);
          }}
        >
          <Settings size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <ThemeToggle />
      </div>
      {settingsOpen && (
        <SettingsDialog onClose={() => setSettingsOpen(false)} />
      )}
    </nav>
  );
};

export default Rail;
