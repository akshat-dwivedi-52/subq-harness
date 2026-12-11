/** A JSON error the browser can show as it is. */
export const fail = (status: number, error: string): Response =>
  Response.json({ error }, { status });

/**
 * Refuses a browser request that comes from another site. Route Handlers have no CSRF protection of their own (Server Actions do), and these ones spend money
 * (and, once tools arrive, run them), so a page on any other site must not be able to post to them. Browsers always send `Origin` on a cross-site POST;
 * a request without one (curl, a script) is not a browser and is let through. In: the request, out: a refusal, or null when it is fine.
 */
export function refuseCrossSite(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    if (new URL(origin).host === host) return null;
  } catch {
    // an unparsable Origin is refused below
  }
  return fail(403, "Cross-site requests are not allowed.");
}
