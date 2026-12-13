"use client";

import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import ActionEditor from "./ActionEditor";
import ActionList, { type StateFilter } from "./ActionList";
import NewAction from "./NewAction";
import { useSchedule } from "./useSchedule";

// The trail above an open action or the new-action form: where it is, and the way back.
const Crumbs = ({ here }: { here: string }) => (
  <nav className="crumbs" aria-label="Breadcrumb">
    <Link href="/schedule" scroll={false}>
      Scheduled
    </Link>
    <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
    <span aria-current="page">{here}</span>
  </nav>
);

// What shows while the first answer is on its way: the shape of the table, so the page does not jump when it arrives.
const Skeleton = () => (
  <div className="skeleton" aria-hidden="true">
    {[0, 1, 2].map((i) => (
      <div key={i}>
        <i />
        <i />
      </div>
    ))}
  </div>
);

/**
 * The Scheduled page. Two views, told apart by the address (`?id=` for one action, `?new=1` for the form), so a link from a chat opens the action and a reload keeps it:
 * the list, a table of every action with its schedule, next run, last run and state; or one action (or the new-action form) on a page of its own, with a way back.
 */
const SchedulePage = () => {
  const router = useRouter();
  const params = useSearchParams();
  const selectedId = params.get("id");
  const creating = params.get("new") === "1";
  const { data, error, now, refresh } = useSchedule();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StateFilter>("all");

  const go = (to: string) => router.replace(to, { scroll: false });
  const detailOpen = creating || selectedId !== null;
  const selected = data?.actions.find((a) => a.id === selectedId);
  const loaded = data !== undefined && now !== undefined;

  const body = (() => {
    if (!loaded)
      return error ? (
        <div className="notice-card" role="alert">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      ) : (
        <Skeleton />
      );
    if (creating)
      return (
        <NewAction
          key={`new-${params.get("t") ?? ""}`}
          templateId={params.get("t")}
          tools={data.tools}
          now={now}
          onCancel={() => go("/schedule")}
          onCreated={(action) => {
            void refresh();
            go(`/schedule?id=${encodeURIComponent(action.id)}`);
          }}
        />
      );
    if (selected)
      return (
        <ActionEditor
          key={selected.id}
          action={selected}
          tools={data.tools}
          now={now}
          onChanged={refresh}
          onDeleted={() => go("/schedule")}
        />
      );
    if (selectedId)
      return (
        <p className="empty-note">
          There is no scheduled action “{selectedId}”. It may have been deleted.
        </p>
      );
    return (
      <ActionList
        items={data.actions}
        query={query}
        onQuery={setQuery}
        filter={filter}
        onFilter={setFilter}
        now={now}
      />
    );
  })();

  return (
    <div
      className={`sched${loaded && !detailOpen && data.actions.length === 0 ? " is-empty" : ""}`}
    >
      {detailOpen ? (
        <Crumbs
          here={
            creating ? "New action" : (selected?.name ?? selectedId ?? "Action")
          }
        />
      ) : (
        <header className="sched-head">
          <div>
            <h1>
              Scheduled
              {loaded && data.actions.length > 0 && (
                <span className="count">{data.actions.length}</span>
              )}
            </h1>
            <p>Things the Main Agent does on its own, at the time you pick.</p>
          </div>
          <button
            type="button"
            className="pill-button primary"
            aria-label="New action"
            disabled={!loaded}
            onClick={() => go("/schedule?new=1")}
          >
            <Plus size={16} strokeWidth={1.75} />
            <span className="label">New action</span>
          </button>
        </header>
      )}
      {error && loaded && (
        <p className="form-error" role="alert">
          Could not refresh: {error}
        </p>
      )}
      {body}
    </div>
  );
};

export default SchedulePage;
