// Deleting a chat. Kept apart from the route so it can be tested with a fake conversation and a temp folder.
import type { createChatStore } from "./chats";

/** What deleting needs from an open conversation. `announceDeleted` is optional on purpose: see `deleteChat`. */
export interface Closable {
  announceDeleted?: () => void;
  close: () => void;
}

type Store = Pick<ReturnType<typeof createChatStore>, "deleteFiles" | "remove">;

/**
 * Deletes a chat: tells the tabs showing it, closes it (that aborts a running reply and flushes pending saves, so nothing is written after its folder is gone), removes its
 * saved conversation and its entry. In: the id and where to find an open conversation (taking it out of the registry) and the chat store. Throws only when the files cannot be removed.
 */
export function deleteChat(
  id: string,
  deps: { take: (id: string) => Closable | undefined; store: Store },
): void {
  const live = deps.take(id);
  if (live) {
    // Telling other tabs and closing are courtesies: neither may stand between the person and the deletion. In development a conversation opened before the last code
    // change keeps the code it was created with, so it can lack methods this code expects (that crashed a delete once). Each step is tried on its own.
    attempt(id, "announce", () => live.announceDeleted?.());
    attempt(id, "close", () => live.close());
  }
  deps.store.deleteFiles(id);
  deps.store.remove(id);
}

function attempt(id: string, what: string, step: () => void): void {
  try {
    step();
  } catch (err) {
    console.warn(
      `[subq] deleting ${id}: could not ${what} the open conversation (deleting anyway):`,
      err,
    );
  }
}
