"use client";

import { ArrowLeft, CalendarClock, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import ActionEditor from "./ActionEditor";
import ActionList, { type StateFilter } from "./ActionList";
import NewAction from "./NewAction";
import { useSchedule } from "./useSchedule";

/**
 * The Scheduled page: the list of actions on the left, the chosen one on the right (its state, settings and run history), or the form of a new one. What is open lives in the
 * address (`?id=` or `?new=1`), so a link from a chat opens the action and a reload keeps it.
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

  const body = (() => {
    if (data === undefined || now === undefined)
      return error ? (
        <div className="notice-card" role="alert">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      ) : (
        <p className="empty-note">Loading…</p>
      );
    return (
      <div
        className={`split${detailOpen ? " has-detail" : ""}${data.actions.length === 0 ? " is-empty" : ""}`}
      >
        <ActionList
          items={data.actions}
          selectedId={creating ? null : selectedId}
          query={query}
          onQuery={setQuery}
          filter={filter}
          onFilter={setFilter}
          now={now}
          onSelect={(id) => go(`/schedule?id=${encodeURIComponent(id)}`)}
        />
        <div className="pane">
          {detailOpen && (
            <Link href="/schedule" className="back" scroll={false}>
              <ArrowLeft size={14} strokeWidth={1.75} /> All actions
            </Link>
          )}
          {creating ? (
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
          ) : selected ? (
            <ActionEditor
              key={selected.id}
              action={selected}
              tools={data.tools}
              now={now}
              onChanged={refresh}
              onDeleted={() => go("/schedule")}
            />
          ) : selectedId ? (
            <p className="empty-note">
              There is no scheduled action “{selectedId}”. It may have been
              deleted.
            </p>
          ) : data.actions.length === 0 ? null : (
            <div className="placeholder">
              <CalendarClock size={28} strokeWidth={1.5} />
              <p>Pick an action to see and edit it, or create a new one.</p>
            </div>
          )}
        </div>
      </div>
    );
  })();

  return (
    <div className="sched">
      <header className="sched-head">
        <div>
          <h1>Scheduled</h1>
          <p>Things the Main Agent does on its own, at the time you pick.</p>
        </div>
        <button
          type="button"
          className="pill-button"
          disabled={data === undefined}
          onClick={() => go("/schedule?new=1")}
        >
          <Plus size={16} strokeWidth={1.75} />
          <span className="label">New action</span>
        </button>
      </header>
      {error && data !== undefined && (
        <p className="form-error" role="alert">
          Could not refresh: {error}
        </p>
      )}
      {body}
    </div>
  );
};

export default SchedulePage;
