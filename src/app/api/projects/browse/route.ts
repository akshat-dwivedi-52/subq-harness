import { connection } from "next/server";
import { fail, refuseCrossSite } from "@/server/guard";
import { ProjectError, projects } from "@/server/projects";

/** The sub-folders of a folder (`?path=`, default the home folder; `?hidden=1` includes the ones starting with a dot): what the "add a project" dialog lets the person click through. */
export async function GET(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  await connection();
  const url = new URL(request.url);
  try {
    return Response.json(
      projects.browse(
        url.searchParams.get("path") ?? undefined,
        url.searchParams.get("hidden") === "1",
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof ProjectError) return fail(400, err.message);
    throw err;
  }
}
