"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScheduleListing } from "@/lib/schedule";
import { api } from "./api";
import { subscribeScheduleEvents } from "./events";

/** The safety net: the list is read again this often even if no change was announced (a missed nudge, a sleeping laptop). */
const POLL_MS = 30_000;
/** How often "now" moves on, so "in 2 h" and the past-time check stay right while the page is open. */
const CLOCK_MS = 30_000;

/**
 * The scheduled actions, kept current. The server announces every change (a run started or finished, an action edited by the Main Agent in a chat) over one connection, and each
 * announcement makes the list be read again. `now` is read in the browser only (a server render must not read the clock), so it is undefined until the page has loaded.
 */
export function useSchedule() {
  const [data, setData] = useState<ScheduleListing | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [now, setNow] = useState<Date | undefined>();
  // Answers can arrive out of order; only the newest request may set the list.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const listing = await api.list();
      if (mine !== latest.current) return;
      setData(listing);
      setError(undefined);
    } catch (err) {
      if (mine !== latest.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Any announcement (ready after a reconnect, changed, delivered) is a reason to read the list again.
    const stopListening = subscribeScheduleEvents(() => void refresh());
    const poll = setInterval(() => void refresh(), POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      stopListening();
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  return { data, error, now, refresh };
}
