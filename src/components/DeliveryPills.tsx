"use client";

import { Check, Clock8, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  describeDelivery,
  dropPill,
  type Pill,
  pillHref,
  pushPill,
} from "@/lib/deliveries";
import "@/styles/delivery.css";
import { subscribeScheduleEvents } from "./schedule/events";

/** How long an island stays. Pointing at it, focusing it, or looking at another tab holds the clock. */
const SHOW_MS = 9000;
/** The length of the leaving animation (delivery.css has the same number). */
const LEAVE_MS = 320;
/** The pause between the capsule appearing as a dot and it opening up (a beat, so the two read as two movements). */
const OPEN_AFTER_MS = 130;

const GLYPHS = { ok: Check, late: Clock8, failed: X } as const;

// One island: a black capsule that arrives as a dot and opens to show what was delivered. A click goes to it; the × opens up beside it when it is pointed at.
const DeliveryIsland = ({
  pill,
  onGone,
}: {
  pill: Pill;
  onGone: (key: number) => void;
}) => {
  const { tone, title, subtitle } = describeDelivery(pill);
  const Glyph = GLYPHS[tone];
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [held, setHeld] = useState(false);
  const [hidden, setHidden] = useState(false);
  const left = useRef(SHOW_MS);
  const started = useRef(0);

  const leave = useCallback(() => {
    setLeaving(true);
    setTimeout(() => onGone(pill.key), LEAVE_MS);
  }, [onGone, pill.key]);

  // Dot first, then the opening.
  useEffect(() => {
    const timer = setTimeout(() => setOpen(true), OPEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // The clock runs only while the island is neither held nor out of sight; what was left when it stopped is what it resumes with.
  const running = !held && !hidden && !leaving;
  useEffect(() => {
    if (!running) return;
    started.current = Date.now();
    const timer = setTimeout(leave, left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - started.current));
    };
  }, [running, leave]);

  // Pointing at either control, or focusing it, holds the clock.
  const hold = {
    onPointerEnter: () => setHeld(true),
    onPointerLeave: () => setHeld(false),
    onFocus: () => setHeld(true),
    onBlur: () => setHeld(false),
  };

  return (
    <div
      className={`island ${tone}${open && !leaving ? " open" : ""}${leaving ? " leaving" : ""}`}
    >
      <div className="island-shell">
        <Link
          className="island-link"
          href={pillHref(pill)}
          scroll={false}
          aria-label={`${title}: ${subtitle}`}
          onClick={leave}
          {...hold}
        >
          <span className="island-glyph" aria-hidden="true">
            <Glyph size={13} strokeWidth={3} />
          </span>
          <span className="island-reveal">
            <span className="island-text">
              <span className="island-name">{title}</span>
              <span className="island-status">{subtitle}</span>
            </span>
          </span>
        </Link>
        <span className="island-more">
          <span className="island-more-inner">
            <button
              type="button"
              className="island-close"
              aria-label="Dismiss"
              onClick={leave}
              {...hold}
            >
              <X size={12} strokeWidth={2.4} />
            </button>
          </span>
        </span>
      </div>
    </div>
  );
};

/**
 * A black capsule at the top-centre of whatever page is open whenever a scheduled action's result is delivered, in the manner of a phone's dynamic island: it arrives as a dot,
 * opens up to the action's name and how it went, and a click opens that action on the Scheduled page. It listens to the same live channel as the Scheduled page (one shared
 * connection), so it shows on the chat too. A delivery that happens while no page is open is not shown; the Scheduled page has it.
 */
const DeliveryPills = () => {
  const [pills, setPills] = useState<Pill[]>([]);
  const count = useRef(0);

  useEffect(
    () =>
      subscribeScheduleEvents((event) => {
        if (event.t === "delivered")
          setPills((current) => pushPill(current, event, ++count.current));
      }),
    [],
  );
  const gone = useCallback(
    (key: number) => setPills((current) => dropPill(current, key)),
    [],
  );

  return (
    <div className="delivery-pills" role="status" aria-live="polite">
      {pills.map((pill) => (
        <DeliveryIsland key={pill.key} pill={pill} onGone={gone} />
      ))}
    </div>
  );
};

export default DeliveryPills;
