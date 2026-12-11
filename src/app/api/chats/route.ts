import { connection } from "next/server";
import { chats } from "@/server/chats";
import { peekConversation } from "@/server/registry";

/** The saved chats, in sidebar order (pinned first, then newest first). */
export async function GET() {
  // The answer depends on what is on disk right now: never prerender or cache it.
  await connection();
  const list = chats.list({
    isLive: (id) => peekConversation(id) !== undefined,
    isBusy: (id) => peekConversation(id)?.busy ?? false,
  });
  return Response.json(
    { chats: list },
    { headers: { "Cache-Control": "no-store" } },
  );
}
