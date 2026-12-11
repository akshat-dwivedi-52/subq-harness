import { connection } from "next/server";
import { schedule } from "@/server/schedule";

const encoder = new TextEncoder();

/**
 * Tells every open page what happens to scheduled actions, as Server-Sent Events: `{"t":"changed"}` when anything changed (an action was created, started, finished, missed, edited
 * or deleted; the page then reads the list again), and `{"t":"delivered","id","name","status","late"}` when a result is delivered (the pill at the top of every page). A quiet
 * connection costs nothing. Reading `request.signal` keeps this handler dynamic.
 */
export async function GET(request: Request) {
  // Dynamic before anything else: a build must never reach `schedule()`, which builds the scheduler.
  await connection();
  let stop = (): void => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string): void => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop(); // the connection is already closed
        }
      };
      // Many events can come at once (a run starting and finishing): they become one nudge, so the page does not read the list ten times in a row.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const host = schedule();
      // A delivery goes out at once (it is the news); the list nudge below is debounced.
      // (A dev server started before this existed still holds the old host object, which has no such method: the page then just gets no pills until a restart.)
      const stopDeliveries =
        typeof host.onDelivered === "function"
          ? host.onDelivered((delivery) =>
              write(
                `data: ${JSON.stringify({ t: "delivered", ...delivery })}\n\n`,
              ),
            )
          : () => {};
      const unsubscribe = host.subscribe(() => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = undefined;
          write(`data: ${JSON.stringify({ t: "changed" })}\n\n`);
        }, 150);
      });
      write(`data: ${JSON.stringify({ t: "ready" })}\n\n`);
      const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
      stop = () => {
        clearInterval(heartbeat);
        if (timer) clearTimeout(timer);
        unsubscribe();
        stopDeliveries();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      request.signal.addEventListener("abort", stop, { once: true });
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
