// The list of saved chats for the sidebar: titles, pins and times, in one small file next to the SDK's saved conversations (`<home>/harness/chats.json`).
// The SDK owns the conversations themselves (`<home>/sessions/<id>/`); this index only exists so listing 50 chats never means loading 50 histories
// (with a 4M-token window one history can be megabytes). Chats that predate the index, or whose entry was lost, are rebuilt from their saved session once.
import fs from "node:fs";
import path from "node:path";
import { loadSessionDir, sessionDirFor } from "agent-accelerator";
import { cleanTitle, isConversationId, titleFrom } from "@/lib/chats";
import type { AttachmentInfo, ChatSummary } from "@/lib/protocol";
import { historyToChat } from "./history";
import { researchFile } from "./research-log";
import { HOME_DIR } from "./subq";

interface ChatRecord {
  title: string;
  /** `auto`: taken from the first message. `user`: the person renamed it (never overwritten). */
  titleSource: "auto" | "user";
  pinned: boolean;
  pinnedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** The project this chat was started in (see lib/projects.ts); absent for a chat outside any project. Fixed for the chat's life. */
  projectId?: string;
}

interface Index {
  version: 1;
  chats: Record<string, ChatRecord>;
}

// A chat created a moment ago has an entry before the SDK has written its files (it saves in batches): such an entry is not "missing".
const NEW_GRACE_MS = 60_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// One entry as read from disk, or undefined when it is not usable (a hand edit, a future version): it is rebuilt from the session instead.
function readRecord(value: unknown): ChatRecord | undefined {
  if (!isRecord(value)) return undefined;
  const {
    title,
    titleSource,
    pinned,
    pinnedAt,
    createdAt,
    updatedAt,
    projectId,
  } = value;
  if (typeof title !== "string" || title.length === 0) return undefined;
  if (typeof createdAt !== "number" || typeof updatedAt !== "number")
    return undefined;
  return {
    title,
    titleSource: titleSource === "user" ? "user" : "auto",
    pinned: pinned === true,
    pinnedAt: pinned === true && typeof pinnedAt === "number" ? pinnedAt : null,
    createdAt,
    updatedAt,
    ...(typeof projectId === "string" ? { projectId } : {}),
  };
}

const mtime = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

/** Creates the chat index of one home folder. The app uses `chats` below; tests make their own over a temp folder. */
export function createChatStore(home: string) {
  const sessionsDir = path.join(home, "sessions");
  const indexDir = path.join(home, "harness");
  const indexFile = path.join(indexDir, "chats.json");

  // Every operation reads and writes the file synchronously. Route handlers can have separate copies of this module, so nothing is cached in memory:
  // the file is the one truth, and a read-change-write with no await in between cannot interleave with another request.
  function read(): Index {
    let text: string;
    try {
      text = fs.readFileSync(indexFile, "utf8");
    } catch {
      return { version: 1, chats: {} };
    }
    try {
      const parsed: unknown = JSON.parse(text);
      const chats: Record<string, ChatRecord> = {};
      if (isRecord(parsed) && isRecord(parsed.chats))
        for (const [id, value] of Object.entries(parsed.chats)) {
          const record = readRecord(value);
          if (record && isConversationId(id)) chats[id] = record;
        }
      return { version: 1, chats };
    } catch {
      // Damaged: keep it for inspection and start again. The chats themselves are intact, so the list is rebuilt from their sessions (names and pins are lost).
      try {
        fs.renameSync(indexFile, `${indexFile}.corrupt-${Date.now()}`);
      } catch {
        // nothing more to do
      }
      return { version: 1, chats: {} };
    }
  }

  function write(index: Index): void {
    fs.mkdirSync(indexDir, { recursive: true, mode: 0o700 });
    const tmp = `${indexFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.renameSync(tmp, indexFile);
  }

  // The last time anything was saved in the chat's folder (the SDK appends to the journal at every step).
  const activity = (id: string): number =>
    Math.max(
      mtime(path.join(sessionsDir, id, "session.json")),
      mtime(path.join(sessionsDir, id, "journal.ndjson")),
    );

  // A folder is a real chat once the SDK saved something in it. A blank chat that was only opened has just its `.lock`.
  const hasSavedChat = (id: string): boolean => activity(id) > 0;

  // Rebuilds an entry from the saved conversation: its title is the first thing said in it.
  function derive(id: string): ChatRecord {
    const folder = path.join(sessionsDir, id);
    let title = "Untitled chat";
    try {
      const saved = loadSessionDir(folder);
      const first = historyToChat(saved?.session.messages ?? []).find(
        (m) => m.role === "user",
      );
      if (first?.role === "user")
        title = titleFrom(first.text, first.attachments);
    } catch {
      // an unreadable session still gets listed, so it can be opened or deleted
    }
    const updatedAt = activity(id) || Date.now();
    let createdAt = updatedAt;
    try {
      const st = fs.statSync(folder);
      createdAt = st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs;
    } catch {
      // keep updatedAt
    }
    return {
      title,
      titleSource: "auto",
      pinned: false,
      pinnedAt: null,
      createdAt: Math.min(createdAt, updatedAt),
      updatedAt,
    };
  }

  return {
    /** A message was sent in the chat: the first one creates the entry (and names it), later ones only mark it active. */
    recordMessage(
      id: string,
      text: string,
      attachments: readonly AttachmentInfo[] = [],
      projectId?: string,
    ): void {
      const index = read();
      const now = Date.now();
      const existing = index.chats[id];
      if (existing) existing.updatedAt = now;
      else
        index.chats[id] = {
          title: titleFrom(text, attachments),
          titleSource: "auto",
          pinned: false,
          pinnedAt: null,
          createdAt: now,
          updatedAt: now,
          ...(projectId ? { projectId } : {}),
        };
      write(index);
    },

    /** The project a chat belongs to: its id; null for a saved chat outside any project; undefined when the chat is not saved yet (it may still be given one). */
    projectOf(id: string): string | null | undefined {
      const record = read().chats[id];
      return record ? (record.projectId ?? null) : undefined;
    },

    /** Marks an existing chat active (a reply just ended). A chat that is not listed (deleted meanwhile) stays gone. */
    touch(id: string): void {
      const index = read();
      const record = index.chats[id];
      if (!record) return;
      record.updatedAt = Date.now();
      write(index);
    },

    /** Renames a chat; out: false when there is no such chat or the name is not acceptable. */
    rename(id: string, title: string): boolean {
      const clean = cleanTitle(title);
      const index = read();
      const record = index.chats[id];
      if (!record || clean === undefined) return false;
      record.title = clean;
      record.titleSource = "user";
      write(index);
      return true;
    },

    /** Pins or unpins a chat; out: false when there is no such chat. */
    setPinned(id: string, pinned: boolean): boolean {
      const index = read();
      const record = index.chats[id];
      if (!record) return false;
      if (record.pinned === pinned) return true;
      record.pinned = pinned;
      record.pinnedAt = pinned ? Date.now() : null;
      write(index);
      return true;
    },

    /** Forgets a chat's entry (its saved conversation is deleted separately by `deleteFiles`). */
    remove(id: string): void {
      const index = read();
      if (!index.chats[id]) return;
      delete index.chats[id];
      write(index);
    },

    /** Deletes the chat's saved conversation from disk. Close the live conversation first, or it may save again. */
    deleteFiles(id: string): void {
      fs.rmSync(sessionDirFor(sessionsDir, id), {
        recursive: true,
        force: true,
      });
      // what its research did is part of the chat
      fs.rmSync(researchFile(home, id), { force: true });
    },

    /**
     * The chats, in the order the sidebar shows them: pinned first (most recently pinned on top), then newest first. Adds chats the index does not know, drops entries whose
     * conversation is gone. In: whether a chat is open on the server and whether it is writing a reply, out: summaries.
     */
    list(state: {
      isLive(id: string): boolean;
      isBusy(id: string): boolean;
    }): ChatSummary[] {
      const index = read();
      const now = Date.now();
      let changed = false;

      let folders: string[] = [];
      try {
        folders = fs
          .readdirSync(sessionsDir, { withFileTypes: true })
          .filter(
            (entry) => entry.isDirectory() && isConversationId(entry.name),
          )
          .map((entry) => entry.name);
      } catch {
        // no sessions yet
      }
      const saved = new Set(folders.filter(hasSavedChat));

      for (const id of saved)
        if (!index.chats[id]) {
          index.chats[id] = derive(id);
          changed = true;
        }
      for (const [id, record] of Object.entries(index.chats)) {
        if (
          saved.has(id) ||
          state.isLive(id) ||
          now - record.updatedAt < NEW_GRACE_MS
        )
          continue;
        delete index.chats[id];
        changed = true;
      }
      if (changed) write(index);

      return Object.entries(index.chats)
        .map(([id, record]) => ({
          id,
          title: record.title,
          pinned: record.pinned,
          pinnedAt: record.pinnedAt,
          projectId: record.projectId ?? null,
          createdAt: record.createdAt,
          // The folder's own timestamp wins when it is newer: a reply finished by a process that never told the index (a crash, an older build) still sorts right.
          updatedAt: Math.max(record.updatedAt, activity(id)),
          busy: state.isBusy(id),
        }))
        .sort((a, b) =>
          a.pinned !== b.pinned
            ? a.pinned
              ? -1
              : 1
            : a.pinned
              ? (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0)
              : b.updatedAt - a.updatedAt,
        );
    },
  };
}

/** The app's chat index, over the app's home folder. */
export const chats = createChatStore(HOME_DIR);
