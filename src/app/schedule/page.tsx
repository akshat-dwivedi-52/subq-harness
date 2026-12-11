import type { Metadata } from "next";
import { Suspense } from "react";
import SchedulePage from "@/components/schedule/SchedulePage";
import "@/styles/schedule.css";

export const metadata: Metadata = { title: "Scheduled · SubQ Harness" };

// The page shares the sidebar, the top bar and the chat connection with the chat (layout.tsx). `useSearchParams` (what is open) needs a Suspense boundary.
export default function Page() {
  return (
    <main className="page">
      <div className="page-scroll">
        <Suspense fallback={<p className="sched-loading">Loading…</p>}>
          <SchedulePage />
        </Suspense>
      </div>
    </main>
  );
}
