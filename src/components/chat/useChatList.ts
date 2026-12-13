"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatSummary } from "@/lib/protocol";

const POLL_MS = 4000;

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: string;
  } | null;
  return body?.error ?? `The server answered ${res.status}.`;
}

interface Options {
  /** A chat that is open here was deleted: move on to a blank one. */
  leaveChat: (id: string) => void;
  /** Shows a failure under the prompt box. */
  reportError: (message: string) => void;
}

/** The saved chats for the sidebar, kept fresh, with pin / rename / delete that show their effect at once and put things back if the server says no. */
export function useChatList({ leaveChat, reportError }: Options) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [ready, setReady] = useState(false);
  // Only the newest request may write: a slow answer to an older one must not bring back what a newer one removed.
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const res = await fetch("/api/chats", { cache: "no-store" });
      if (!res.ok || mine !== latest.current) return;
      const body = (await res.json()) as { chats: ChatSummary[] };
      setChats(body.chats);
      setReady(true);
    } catch {
      // offline: the list stays as it was, the connection indicator says why
    }
  }, []);

  // A burst of events (a reply ending, a message sent) asks for one refresh, not several.
  const refreshSoon = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), 250);
  }, [refresh]);

  // Fresh on load, and whenever the person comes back to this tab (another tab may have added, renamed or deleted chats).
  useEffect(() => {
    void refresh();
    const again = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
      clearTimeout(timer.current);
    };
  }, [refresh]);

  // A reply keeps being written in a chat that is not open: while one is, look again every few seconds so its dot goes out when it is done.
  const anyBusy = chats.some((chat) => chat.busy);
  useEffect(() => {
    if (!anyBusy) return;
    const poll = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(poll);
  }, [anyBusy, refresh]);

  const patch = useCallback(
    async (
      id: string,
      body: { title?: string; pinned?: boolean },
    ): Promise<boolean> => {
      try {
        const res = await fetch(`/api/chats/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.ok) return true;
        reportError(await errorOf(res));
      } catch {
        reportError("Could not reach the server.");
      }
      void refresh(); // put the list back as the server has it
      return false;
    },
    [refresh, reportError],
  );

  const pin = useCallback(
    (id: string, pinned: boolean) => {
      latest.current += 1;
      setChats((list) =>
        list.map((chat) =>
          chat.id === id
            ? { ...chat, pinned, pinnedAt: pinned ? Date.now() : null }
            : chat,
        ),
      );
      return patch(id, { pinned });
    },
    [patch],
  );

  const rename = useCallback(
    (id: string, title: string) => {
      latest.current += 1;
      setChats((list) =>
        list.map((chat) => (chat.id === id ? { ...chat, title } : chat)),
      );
      return patch(id, { title });
    },
    [patch],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      latest.current += 1;
      try {
        const res = await fetch(`/api/chats/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          reportError(await errorOf(res));
          return false;
        }
      } catch {
        reportError("Could not reach the server.");
        return false;
      }
      latest.current += 1;
      setChats((list) => list.filter((chat) => chat.id !== id));
      leaveChat(id);
      return true;
    },
    [leaveChat, reportError],
  );

  return { chats, ready, refresh, refreshSoon, pin, rename, remove };
}
