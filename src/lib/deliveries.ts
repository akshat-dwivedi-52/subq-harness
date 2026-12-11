// A scheduled action was delivered: what the server announces, how the pill words it, and how pills stack. Pure, shared by the server and the browser.

/** What the server tells every open page when a run's result is delivered. */
export interface Delivery {
  id: string;
  name: string;
  status: "ok" | "failed";
  /** The result arrived after its delivery time. */
  late: boolean;
}

/** What one connection of `GET /api/schedule/events` carries. */
export type ScheduleEvent =
  | { t: "ready" }
  | { t: "changed" }
  | ({ t: "delivered" } & Delivery);

/** A delivery from the SDK's event data (or anything else), checked; undefined when it is not one. */
export function parseDelivery(raw: unknown): Delivery | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id === "") return undefined;
  if (typeof r.name !== "string") return undefined;
  return {
    id: r.id,
    name: r.name,
    status: r.status === "ok" ? "ok" : "failed",
    late: r.late === true,
  };
}

/** One line of the live channel (`data: ...`) as an event; undefined when it is not one of ours. */
export function parseScheduleEvent(text: string): ScheduleEvent | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const t = (raw as { t?: unknown }).t;
  if (t === "ready" || t === "changed") return { t };
  if (t === "delivered") {
    const delivery = parseDelivery(raw);
    return delivery ? { t: "delivered", ...delivery } : undefined;
  }
  return undefined;
}

/** How a delivery looks: its colour family, and its two lines. */
export type Tone = "ok" | "late" | "failed";

export function describeDelivery(delivery: Delivery): {
  tone: Tone;
  title: string;
  subtitle: string;
} {
  const title = delivery.name.trim() || "Scheduled action";
  if (delivery.status !== "ok")
    return { tone: "failed", title, subtitle: "Failed" };
  if (delivery.late) return { tone: "late", title, subtitle: "Delivered late" };
  return { tone: "ok", title, subtitle: "Delivered" };
}

/** A pill on screen: a delivery and a key that is new for every arrival (so an action delivered twice animates in twice). */
export interface Pill extends Delivery {
  key: number;
}

/** The most pills on screen at once. */
export const MAX_PILLS = 3;

/** The pills with a new delivery on top. The same action delivered again replaces its own pill; more than `max` drop the oldest. */
export function pushPill(
  pills: readonly Pill[],
  delivery: Delivery,
  key: number,
  max = MAX_PILLS,
): Pill[] {
  return [
    { ...delivery, key },
    ...pills.filter((p) => p.id !== delivery.id),
  ].slice(0, max);
}

/** The pills without the one with this key. */
export const dropPill = (pills: readonly Pill[], key: number): Pill[] =>
  pills.filter((p) => p.key !== key);

/** Where clicking a pill goes. */
export const pillHref = (delivery: Pick<Delivery, "id">): string =>
  `/schedule?id=${encodeURIComponent(delivery.id)}`;
