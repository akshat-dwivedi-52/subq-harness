"use client";

import {
  BookOpen,
  CalendarClock,
  CalendarDays,
  ChevronRight,
  Clock8,
  Moon,
  Repeat,
  Search,
  Sunrise,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import type { ComponentType } from "react";
import type { ScheduledAction } from "@/lib/schedule";
import {
  actionSchedule,
  friendlyWhen,
  momentOf,
  TEMPLATES,
  templateWhen,
  untilLabel,
} from "@/lib/schedule-form";
import StateBadge, { stateOf } from "./StateBadge";

export type StateFilter = "all" | ReturnType<typeof stateOf>;
const FILTERS: StateFilter[] = ["all", "waiting", "running", "missed", "done"];
const FILTER_LABELS: Record<StateFilter, string> = {
  all: "All",
  waiting: "Waiting",
  running: "Running",
  missed: "Missed",
  done: "Done",
};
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

interface Cell {
  main: string;
  /** A second, quieter line. */
  sub?: string;
  tone?: "live" | "warn" | "bad" | "quiet";
}

/** The "Next run" cell: what matters about the future of an action in its state. */
export function nextCell(a: ScheduledAction, now: Date): Cell {
  switch (stateOf(a)) {
    case "running":
      return {
        main: "Running now",
        sub: a.current
          ? `Started ${friendlyWhen(a.current.cookStartedAt, now, { inSentence: true })}`
          : undefined,
        tone: "live",
      };
    case "missed":
      return {
        main: `Was due ${friendlyWhen(a.nextDeliverAt, now, { inSentence: true })}`,
        sub: "Needs a decision",
        tone: "warn",
      };
    case "done":
      return { main: "–", tone: "quiet" };
    default: {
      const at = momentOf(a.nextDeliverAt);
      return {
        main: friendlyWhen(a.nextDeliverAt, now),
        sub: at ? untilLabel(at.getTime() - now.getTime()) : undefined,
      };
    }
  }
}

/** The "Last run" cell: when it last delivered and how that went. */
export function lastCell(a: ScheduledAction, now: Date): Cell {
  if (!a.lastRun) return { main: "Never run", tone: "quiet" };
  const failed = a.lastRun.status !== "ok";
  return {
    main: friendlyWhen(a.lastRun.deliveredAt, now),
    sub: `${failed ? "Failed" : "Succeeded"}${a.lastRun.late ? " · late" : ""}`,
    tone: failed ? "bad" : undefined,
  };
}

const CellView = ({ cell }: { cell: Cell }) => (
  <span className={`cell${cell.tone ? ` ${cell.tone}` : ""}`}>
    <span className="cell-main" title={cell.main}>
      {cell.main}
    </span>
    {cell.sub && <span className="cell-sub">{cell.sub}</span>}
  </span>
);

/** The whole list in three facts: how many are active, which one runs next, and the last one that ran. */
export interface Summary {
  /** Everything that has not finished for good (a finished one-shot is not active). */
  active: number;
  running: number;
  waiting: number;
  missed: number;
  next?: { action: ScheduledAction; at: Date };
  last?: { action: ScheduledAction; at: Date; ok: boolean; late: boolean };
}

export function summarize(items: ScheduledAction[]): Summary {
  const summary: Summary = { active: 0, running: 0, waiting: 0, missed: 0 };
  for (const action of items) {
    const state = stateOf(action);
    if (state !== "done") summary.active += 1;
    if (state === "running") summary.running += 1;
    if (state === "missed") summary.missed += 1;
    if (state === "waiting") {
      summary.waiting += 1;
      const at = momentOf(action.nextDeliverAt);
      if (at && (!summary.next || at < summary.next.at))
        summary.next = { action, at };
    }
    if (action.lastRun) {
      const at = momentOf(action.lastRun.deliveredAt);
      if (at && (!summary.last || at > summary.last.at))
        summary.last = {
          action,
          at,
          ok: action.lastRun.status === "ok",
          late: action.lastRun.late,
        };
    }
  }
  return summary;
}

/** An icon for each starter idea; anything new falls back to the clock. */
const IDEA_ICONS: Record<
  string,
  ComponentType<{ size?: number; strokeWidth?: number }>
> = {
  quote: Sunrise,
  "week-plan": CalendarDays,
  reflect: Moon,
  word: BookOpen,
};

/** What kind an action is, for its icon: it repeats, or it runs once. */
const KindIcon = ({ action }: { action: ScheduledAction }) =>
  action.schedule.repeatEvery ? (
    <Repeat size={17} strokeWidth={1.75} aria-hidden="true" />
  ) : (
    <CalendarClock size={17} strokeWidth={1.75} aria-hidden="true" />
  );

/** Three numbers' worth of calm: active, next run, last run. */
const SummaryStrip = ({
  items,
  now,
}: {
  items: ScheduledAction[];
  now: Date;
}) => {
  const s = summarize(items);
  const parts = [
    s.running > 0 && `${s.running} running`,
    s.waiting > 0 && `${s.waiting} waiting`,
    s.missed > 0 && `${s.missed} missed`,
  ].filter(Boolean);
  return (
    <div className="summary">
      <div className="stat">
        <span className="stat-label">Active</span>
        <span className="stat-value">{s.active}</span>
        <span className="stat-sub">
          {parts.length > 0 ? parts.join(" · ") : "Nothing active"}
        </span>
      </div>
      <div className="stat">
        <span className="stat-label">Next run</span>
        {s.next ? (
          <>
            <span className="stat-value">
              {friendlyWhen(s.next.action.nextDeliverAt, now)}
            </span>
            <span className="stat-sub">
              {s.next.action.name} ·{" "}
              {untilLabel(s.next.at.getTime() - now.getTime())}
            </span>
          </>
        ) : (
          <>
            <span className="stat-value quiet">Nothing waiting</span>
            <span className="stat-sub">New actions show up here</span>
          </>
        )}
      </div>
      <div className="stat">
        <span className="stat-label">Last run</span>
        {s.last ? (
          <>
            <span className="stat-value">
              {friendlyWhen(s.last.action.lastRun?.deliveredAt, now)}
            </span>
            <span className="stat-sub">
              {s.last.action.name} · {s.last.ok ? "Succeeded" : "Failed"}
              {s.last.late ? " · late" : ""}
            </span>
          </>
        ) : (
          <>
            <span className="stat-value quiet">No runs yet</span>
            <span className="stat-sub">Results are saved here</span>
          </>
        )}
      </div>
    </div>
  );
};

/** A made-up action card, only to show what one looks like. */
const Ghost = () => (
  <div className="ghosts" aria-hidden="true">
    <div className="ghost g3" />
    <div className="ghost g2" />
    <div className="ghost g1">
      <span className="tile">
        <Repeat size={17} strokeWidth={1.75} />
      </span>
      <span className="ghost-text">
        <b>Morning briefing</b>
        <i>Every day at 8:00 AM</i>
      </span>
      <span className="pill state waiting">Waiting</span>
    </div>
  </div>
);

/** What to show before anything is scheduled: a picture of what one looks like, what this is for, and a few ideas to start from, each with when it would run. */
const Welcome = () => (
  <div className="welcome">
    <Ghost />
    <h2>Put the Main Agent on a schedule</h2>
    <p>
      Set something up once and it runs on its own, at the time you pick. Every
      result is saved here.
    </p>
    <div className="welcome-ideas">
      <span className="ideas-label">Start from an idea</span>
      <ul>
        {TEMPLATES.map((t) => {
          const Icon = IDEA_ICONS[t.id] ?? Clock8;
          return (
            <li key={t.id}>
              <Link href={`/schedule?new=1&t=${t.id}`} scroll={false}>
                <span className="tile small">
                  <Icon size={16} strokeWidth={1.75} />
                </span>
                <span className="idea-title">{t.title}</span>
                <span className="idea-when">{templateWhen(t)}</span>
                <ChevronRight
                  className="idea-go"
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
    <p className="welcome-foot">
      Or just ask in a chat: “every morning at 8, write me a quote”.
    </p>
  </div>
);

/**
 * Every scheduled action as a table: name (with what it does), schedule, next run, last run and state. The whole row opens the action (the name is the link; the row is stretched
 * over it), so the keyboard, middle-click and the back button all work. Search and filters appear only once there are enough actions to need them.
 */
const ActionList = ({
  items,
  query,
  onQuery,
  filter,
  onFilter,
  now,
}: {
  items: ScheduledAction[];
  query: string;
  onQuery: (q: string) => void;
  filter: StateFilter;
  onFilter: (f: StateFilter) => void;
  now: Date;
}) => {
  if (items.length === 0)
    return (
      <section className="list" aria-label="Scheduled actions">
        <Welcome />
      </section>
    );

  const shown = filterActions(items, query, filter);
  const count = (f: StateFilter) =>
    f === "all" ? items.length : items.filter((a) => stateOf(a) === f).length;
  const needsAttention = count("missed");
  return (
    <section className="list" aria-label="Scheduled actions">
      <SummaryStrip items={items} now={now} />
      {items.length >= SEARCH_FROM && (
        <div className="toolbar">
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
                {FILTER_LABELS[f]} <span>{count(f)}</span>
              </button>
            ))}
          </fieldset>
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
        </div>
      )}
      {needsAttention > 0 && filter !== "missed" && (
        <p className="attention" role="status">
          <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {needsAttention === 1
              ? "1 action missed its time and is waiting for you."
              : `${needsAttention} actions missed their time and are waiting for you.`}
          </span>
          <button type="button" onClick={() => onFilter("missed")}>
            Review
          </button>
        </p>
      )}
      {shown.length === 0 ? (
        <p className="empty-note">Nothing matches.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col" className="c-name">
                  Name
                </th>
                <th scope="col" className="c-schedule">
                  Schedule
                </th>
                <th scope="col" className="c-next">
                  Next run
                </th>
                <th scope="col" className="c-last">
                  Last run
                </th>
                <th scope="col" className="c-status">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id} data-state={stateOf(a)}>
                  <td className="c-name">
                    <div className="name-cell">
                      <span className="tile">
                        <KindIcon action={a} />
                      </span>
                      <div className="name-text">
                        <Link
                          className="row-link"
                          href={`/schedule?id=${encodeURIComponent(a.id)}`}
                          scroll={false}
                        >
                          {a.name}
                        </Link>
                        <span className="row-task">
                          {a.task.replace(/\s+/g, " ")}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="c-schedule">
                    <CellView cell={{ main: actionSchedule(a, now) }} />
                  </td>
                  <td className="c-next">
                    <CellView cell={nextCell(a, now)} />
                  </td>
                  <td className="c-last">
                    <CellView cell={lastCell(a, now)} />
                  </td>
                  <td className="c-status">
                    <StateBadge action={a} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export default ActionList;
