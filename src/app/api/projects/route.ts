import { connection } from "next/server";
import { fail, refuseCrossSite } from "@/server/guard";
import { ProjectError, projects } from "@/server/projects";

/** The projects, oldest first. */
export async function GET(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  await connection();
  return Response.json(
    { projects: projects.list() },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Adds a folder as a project. Body: `{ path: string, name?: string }`. */
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected JSON.");
  }
  const { path, name, ...unknown } = (body ?? {}) as Record<string, unknown>;
  if (typeof path !== "string") return fail(400, "Send the folder's path.");
  if (Object.keys(unknown).length > 0)
    return fail(400, `Unknown field: ${Object.keys(unknown).join(", ")}.`);
  if (name !== undefined && typeof name !== "string")
    return fail(400, "name must be text.");
  try {
    return Response.json({ project: projects.add(path, name) });
  } catch (err) {
    if (err instanceof ProjectError) return fail(400, err.message);
    throw err;
  }
}
