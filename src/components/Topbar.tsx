"use client";

import { SquarePen } from "lucide-react";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useChat } from "./chat/ChatProvider";
import SidebarToggle from "./sidebar/SidebarToggle";
import ThemeToggle from "./ThemeToggle";

/** Opens the sidebar and shows the brand while the sidebar is closed (open, the sidebar holds them itself). New chat and the theme switch stay on the right, always. */
const Topbar = () => {
  const { state, newChat } = useChat();
  const blank = state.messages.length === 0 && state.pending.length === 0;
  const pathname = usePathname();
  const router = useRouter();
  const onChat = pathname === "/";
  // On the chat it starts a new one (nothing to do while this one is empty). On any other page it goes back to the chat, on a new one.
  const startChat = () => {
    if (!blank) newChat();
    if (!onChat) router.push("/");
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <SidebarToggle placement="topbar" />
        <div className="brand">
          <Image
            className="logo"
            src="/subq-icon.svg"
            width={22}
            height={22}
            alt=""
            priority
          />
          <span>SubQ Harness</span>
        </div>
      </div>
      <div className="topbar-actions">
        <button
          type="button"
          className="pill-button"
          onClick={startChat}
          disabled={onChat && blank}
          title={
            onChat && blank
              ? "This chat is already empty"
              : onChat
                ? "Start a new chat (this one stays saved)"
                : "Go to a new chat"
          }
        >
          <SquarePen size={16} strokeWidth={1.75} />
          <span className="label">New chat</span>
        </button>
        <ThemeToggle />
      </div>
    </header>
  );
};

export default Topbar;
