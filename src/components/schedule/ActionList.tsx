"use client";

import { Clock8, Search } from "lucide-react";
import Link from "next/link";
import type { ScheduledAction } from "@/lib/schedule";
import { actionSchedule, friendlyWhen, TEMPLATES } from "@/lib/schedule-form";
import StateBadge, { stateOf } from "./StateBadge";

export type StateFilter = "all" | ReturnType<typeof stateOf>;
const FILTERS: StateFilter[] = ["all", "waiting", "running", "missed", "done"];
/** Search and filters appear once the list is long enough to need them. */
const SEARCH_FROM = 6;

/** The actions matching a search (name, id or task) and a state, in the same order. */
export function filterActions(
  items: ScheduledAction[],
  query: string,
  filter: StateFilter,
): ScheduledAction[] {
  const q = query.trim().toLowerCase();
  return items.filter(
    (a) =>
      (filter === "all" || stateOf(a) === filter) &&
      (q === "" ||
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.task.toLowerCase().includes(q)),
  );
}

// The second line of a row: what matters about its state right now, in words.
function status(a: ScheduledAction, now: Date): string {
  switch (stateOf(a)) {
    case "running":
      return "Running now";
    case "missed":
      return "Missed: needs a decision";
    case "done":
      return a.lastRun
        ? `Finished ${friendlyWhen(a.lastRun.deliveredAt, now, { inSentence: true })}`
        : "Finished";
    default:
      return `Next: ${friendlyWhen(a.nextDeliverAt, now, { inSentence: true })}`;
  }
}

/** What to show before anything is scheduled: what this is for, and a few ideas to start from. */
const Welcome = () => (
  <div className="welcome">
    <Clock8 size={28} strokeWidth={1.5} aria-hidden="true" />
    <h2>Nothing scheduled yet</h2>
    <p>
      Set something up once and the Main Agent does it for you on its own, at
      the time you pick. Each result is saved here.
    </p>
    <div className="chips">
      {TEMPLATES.map((t) => (
        <Link
          key={t.id}
          className="idea-chip"
          href={`/schedule?new=1&t=${t.id}`}
          scroll={false}
        >
          {t.title}
        </Link>
      ))}
    </div>
    <p className="muted">
      Or just ask in a chat: “every morning at 8, write me a quote”.
    </p>
  </div>
);

/** The list pane: one calm row per action, and search and filters only once there are enough of them to need that. */
const ActionList = ({
  items,
  selectedId,
  query,
  onQuery,
  filter,
  onFilter,
  onSelect,
  now,
}: {
  items: ScheduledAction[];
  selectedId: string | null;
  query: string;
  onQuery: (q: string) => void;
  filter: StateFilter;
  onFilter: (f: StateFilter) => void;
  onSelect: (id: string) => void;
  now: Date;
}) => {
  const shown = filterActions(items, query, filter);
  const count = (f: StateFilter) =>
    f === "all" ? items.length : items.filter((a) => stateOf(a) === f).length;
  const needsAttention = items.filter((a) => stateOf(a) === "missed").length;
  return (
    <section className="list" aria-label="Scheduled actions">
      {items.length >= SEARCH_FROM && (
        <>
          <label className="list-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search actions"
              aria-label="Search actions"
              value={query}
              onChange={(e) => onQuery(e.target.value)}
            />
          </label>
          <fieldset className="filters" aria-label="Filter by state">
            {FILTERS.filter(
              (f) => f === "all" || count(f) > 0 || filter === f,
            ).map((f) => (
              <button
                type="button"
                key={f}
                aria-pressed={filter === f}
                onClick={() => onFilter(f)}
              >
                {f} <span>{count(f)}</span>
              </button>
            ))}
          </fieldset>
        </>
      )}
      {needsAttention > 0 && (
        <p className="attention" role="status">
          {needsAttention === 1
            ? "1 action missed its time and is waiting for you."
            : `${needsAttention} actions missed their time and are waiting for you.`}
        </p>
      )}
      {items.length === 0 ? (
        <Welcome />
      ) : shown.length === 0 ? (
        <p className="empty-note">Nothing matches.</p>
      ) : (
        <ul>
          {shown.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                className={`item${a.id === selectedId ? " selected" : ""}`}
                aria-current={a.id === selectedId ? "true" : undefined}
                onClick={() => onSelect(a.id)}
              >
                <span className="item-head">
                  <span className="item-name">{a.name}</span>
                  <StateBadge action={a} />
                </span>
                <span className="item-meta">{actionSchedule(a, now)}</span>
                <span className="item-meta soft">{status(a, now)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default ActionList;
