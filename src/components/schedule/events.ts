"use client";

import { parseScheduleEvent, type ScheduleEvent } from "@/lib/deliveries";

// ONE connection to `GET /api/schedule/events` for the whole page, however many parts of it listen (the delivery pill on every page, the Scheduled page's list): it opens with
// the first listener and closes with the last. Every connect/reconnect says `ready`, which makes the list read again; if the browser gives up on an HTTP error, reconnect after 2s.
const listeners = new Set<(event: ScheduleEvent) => void>();
let source: EventSource | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

function connect(): void {
  if (source || listeners.size === 0) return;
  const next = new EventSource("/api/schedule/events");
  source = next;
  next.onmessage = (message: MessageEvent<string>) => {
    const event = parseScheduleEvent(message.data);
    if (!event) return;
    for (const l of [...listeners]) l(event);
  };
  next.onerror = () => {
    if (next.readyState === EventSource.CLOSED && source === next) {
      next.close();
      source = undefined;
      if (listeners.size > 0 && !retry) {
        retry = setTimeout(() => {
          retry = undefined;
          connect();
        }, 2000);
      }
    }
  };
}

/** Calls `listener` for every event of the live channel. Returns the way to stop. */
export function subscribeScheduleEvents(
  listener: (event: ScheduleEvent) => void,
): () => void {
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(retry);
      retry = undefined;
      source?.close();
      source = undefined;
    }
  };
}
