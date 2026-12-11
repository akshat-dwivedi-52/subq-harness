"use client";

import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { THEME_KEY } from "@/lib/theme";

// The theme lives on <html data-theme> (set before the first paint), so the toggle reads it from there instead of keeping a copy that could disagree.
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const isDark = () => document.documentElement.dataset.theme === "dark";

const ThemeToggle = () => {
  // The server cannot know the theme: it renders "light", and the browser corrects it on hydration without a mismatch error.
  const dark = useSyncExternalStore(subscribe, isDark, () => false);

  const toggle = () => {
    const next = dark ? "light" : "dark";
    const apply = () => {
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // storage is blocked: the choice lasts until the page closes
      }
      for (const listener of listeners) listener();
    };
    // View Transition: the browser snapshots the page, applies the change in one step, then cross-fades the snapshots, so every element
    // (gradients, icon filters, scrollbars, shadows) changes together. Without support (or with reduced motion) it simply swaps.
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (!document.startViewTransition || reduceMotion) apply();
    else document.startViewTransition(() => flushSync(apply));
  };

  return (
    <button
      type="button"
      className="pill-button icon"
      onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
    >
      {dark ? (
        <Sun size={17} strokeWidth={1.75} />
      ) : (
        <Moon size={17} strokeWidth={1.75} />
      )}
    </button>
  );
};

export default ThemeToggle;
