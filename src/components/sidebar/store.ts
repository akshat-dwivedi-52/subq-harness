"use client";

import { useSyncExternalStore } from "react";
import { NARROW_QUERY, SIDEBAR_KEY } from "@/lib/sidebar";

// The state lives on <html data-sidebar> (set before the first paint), so this store reads it from there instead of keeping a copy that could disagree.
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const isOpen = () => document.documentElement.dataset.sidebar !== "closed";

export const isNarrow = () => window.matchMedia(NARROW_QUERY).matches;

export function setSidebarOpen(open: boolean): void {
  document.documentElement.dataset.sidebar = open ? "open" : "closed";
  // Only a wide window remembers it: a narrow one opens the sidebar over the page, and must not come back covered after a reload.
  if (!isNarrow()) {
    try {
      localStorage.setItem(SIDEBAR_KEY, open ? "open" : "closed");
    } catch {
      // storage is blocked: the choice lasts until the page closes
    }
  }
  for (const listener of listeners) listener();
}

export const toggleSidebar = () => setSidebarOpen(!isOpen());

/** Whether the sidebar is open. The server cannot know: it renders "open", and the browser corrects it on hydration without a mismatch error. */
export const useSidebarOpen = (): boolean =>
  useSyncExternalStore(subscribe, isOpen, () => true);
