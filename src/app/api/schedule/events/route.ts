import { connection } from "next/server";
import { schedule } from "@/server/schedule";
import { sseResponse } from "@/server/sse";

/**
 * Tells every open page what happens to scheduled actions, as Server-Sent Events: `{"t":"changed"}` when anything changed (an action was created, started, finished, missed, edited
 * or deleted; the page then reads the list again), and `{"t":"delivered","id","name","status","late"}` when a result is delivered (the pill at the top of every page). A quiet
 * connection costs nothing. Reading `request.signal` keeps this handler dynamic.
 */
export async function GET(request: Request) {
  // Dynamic before anything else: a build must never reach `schedule()`, which builds the scheduler.
  await connection();
  return sseResponse(request.signal, (send) => {
    // Many events can come at once (a run starting and finishing): they become one nudge, so the page does not read the list ten times in a row.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const host = schedule();
    // A delivery goes out at once (it is the news); the list nudge below is debounced.
    const stopDeliveries =
      typeof host.onDelivered === "function"
        ? host.onDelivered((delivery) => send({ t: "delivered", ...delivery }))
        : () => {};
    const unsubscribe = host.subscribe(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        send({ t: "changed" });
      }, 150);
    });
    send({ t: "ready" });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
      stopDeliveries();
    };
  });
}
