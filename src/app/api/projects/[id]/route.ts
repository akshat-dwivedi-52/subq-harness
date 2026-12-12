import { isProjectId } from "@/lib/projects";
import { fail, refuseCrossSite } from "@/server/guard";
import { projects } from "@/server/projects";

interface Context {
  params: Promise<{ id: string }>;
}

/** Forgets a project. Its folder and its files are not touched, and neither are its chats (they stay, without file access). */
export async function DELETE(request: Request, context: Context) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const { id } = await context.params;
  if (!isProjectId(id)) return fail(400, "Invalid project id.");
  if (!projects.remove(id)) return fail(404, "No such project.");
  return Response.json({ ok: true });
}
