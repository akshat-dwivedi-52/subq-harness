// Runs once when the server starts (Next's instrumentation hook). It builds the scheduler host, so a scheduled action fires on time after a restart even if nobody has opened
// the app yet: the SDK runs an action only while a live agent of its owner's name exists in the process.
export async function register(): Promise<void> {
  // Node only (not the edge runtime), and not while `next build` collects pages: a build must never start a clock that runs actions.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  try {
    const { schedule } = await import("./server/schedule");
    schedule();
  } catch (err) {
    // The chat still works without scheduling; say why once, here, where the server log is read.
    console.error("[subq] could not start the scheduler:", err);
  }
}
