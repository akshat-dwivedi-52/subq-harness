"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { toggleSidebar, useSidebarOpen } from "./store";

/** The button that opens and closes the sidebar. `topbar` shows only while it is closed (the sidebar has its own while open). */
const SidebarToggle = ({ placement }: { placement: "sidebar" | "topbar" }) => {
  const open = useSidebarOpen();
  const label = open ? "Close sidebar" : "Open sidebar";
  return (
    <button
      type="button"
      className={
        placement === "topbar"
          ? "pill-button icon sidebar-toggle"
          : "side-icon-button"
      }
      onClick={toggleSidebar}
      aria-label={label}
      aria-expanded={open}
      aria-controls="sidebar"
      title={`${label} (Ctrl+B)`}
    >
      {open ? (
        <PanelLeftClose size={18} strokeWidth={1.75} />
      ) : (
        <PanelLeftOpen size={18} strokeWidth={1.75} />
      )}
    </button>
  );
};

export default SidebarToggle;
