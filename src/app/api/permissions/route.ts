import { connection } from "next/server";
import { fail, refuseCrossSite } from "@/server/guard";
import { MAX_ENTRIES } from "@/server/permission-rules";
import { PermissionsRejected, permissions } from "@/server/permissions";
import { AUTO_PROGRAMS } from "@/server/shell-rules";

// A list of a few hundred short lines at most; a body far past that is not a permission list.
const MAX_BODY_BYTES = 100_000;
const noStore = { headers: { "Cache-Control": "no-store" } };

// What the settings card shows: the person's own list, the programs that run without asking and so never need listing, and the most entries it holds.
const state = (allow: string[]) => ({
  allow,
  builtIn: AUTO_PROGRAMS,
  maxEntries: MAX_ENTRIES,
});

/** The commands the person allowed for good (`command(bun test)`), for every project. */
export async function GET(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  await connection();
  return Response.json(state(permissions.list()), noStore);
}

/** Replaces the list with what the person edited. Body: `{ allow: string[] }`. An entry that cannot be saved rejects the whole save and names its line. */
export async function PUT(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES)
    return fail(413, "That is too large to be a permission list.");
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  const { allow, ...unknown } = (body ?? {}) as Record<string, unknown>;
  if (Object.keys(unknown).length > 0)
    return fail(400, `Unknown field: ${Object.keys(unknown).join(", ")}.`);
  try {
    return Response.json(state(permissions.replace(allow)), noStore);
  } catch (err) {
    if (err instanceof PermissionsRejected) return fail(400, err.message);
    throw err;
  }
}
