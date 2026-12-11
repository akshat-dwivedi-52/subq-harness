"use client";

import { parseScheduleEvent, type ScheduleEvent } from "@/lib/deliveries";

// ONE connection to `GET /api/schedule/events` for the whole page, however many parts of it listen (the delivery pill on every page, the Scheduled page's list): it opens with
// the first listener and closes with the last. The browser reconnects by itself after a drop, and every reconnect says `ready`, which makes the list read again.
const listeners = new Set<(event: ScheduleEvent) => void>();
let source: EventSource | undefined;

/** Calls `listener` for every event of the live channel. Returns the way to stop. */
export function subscribeScheduleEvents(
  listener: (event: ScheduleEvent) => void,
): () => void {
  listeners.add(listener);
  if (!source) {
    source = new EventSource("/api/schedule/events");
    source.onmessage = (message: MessageEvent<string>) => {
      const event = parseScheduleEvent(message.data);
      if (!event) return;
      for (const l of [...listeners]) l(event);
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      source?.close();
      source = undefined;
    }
  };
}
