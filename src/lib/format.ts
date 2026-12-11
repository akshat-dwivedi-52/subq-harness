/** Dollars for the usage strip. Replies cost fractions of a cent, so small values keep their digits instead of rounding to "$0.00". Unknown stays unknown, never 0. */
export function usd(value: number | null | undefined): string {
  if (value === null || value === undefined) return "$?";
  if (value === 0) return "$0.00";
  if (value < 0.0001) return "<$0.0001";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

/** Token counts the way people say them: 950, 12.3k, 1.2M. */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`.replace(
    ".0M",
    "M",
  );
}

/** A price with its unit for the model panel: `$0.10 / 1M tokens`, or just `Free`. */
export function perMillionTokens(value: number): string {
  return value === 0 ? "Free" : `${perMillion(value)} / 1M tokens`;
}

/** A price per 1M tokens: `$0.10`, `$0.01`, `Free`. */
export function perMillion(value: number | undefined): string {
  if (value === undefined) return "—";
  if (value === 0) return "Free";
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/** How long a reply took: 850ms, 14.3s, 2m 05s. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(Math.round(seconds - minutes * 60)).padStart(2, "0")}s`;
}
