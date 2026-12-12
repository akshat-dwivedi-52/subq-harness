"use client";

import MaskIcon from "../MaskIcon";
import { toggleSidebar, useSidebarOpen } from "./store";

/** The button that opens and closes the sidebar: the first button of the rail, which is always there and never moves, so the pointer that opened the panel closes it without travelling. */
const SidebarToggle = () => {
  const open = useSidebarOpen();
  const label = open ? "Close sidebar" : "Open sidebar";
  return (
    <button
      type="button"
      className="rail-btn"
      onClick={toggleSidebar}
      aria-label={label}
      aria-expanded={open}
      aria-controls="sidebar"
      data-tooltip={`${label} (Ctrl+B)`}
    >
      <MaskIcon src="/icons/sidebar.svg" />
    </button>
  );
};

export default SidebarToggle;
