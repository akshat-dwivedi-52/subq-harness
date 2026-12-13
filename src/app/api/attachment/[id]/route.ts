import { attachmentStore } from "@/server/attachment-store";
import { fail } from "@/server/guard";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const response = attachmentStore.serve(id);
  return response ?? fail(404, "Attachment not found.");
}
