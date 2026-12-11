import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createChatStore } from "./chats";
import { type Closable, deleteChat } from "./delete";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-delete-"));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

const idle = { isLive: () => false, isBusy: () => false };

// A chat as the app has it: an index entry and a saved conversation on disk.
function savedChat(id: string) {
  const store = createChatStore(home);
  store.recordMessage(id, "hello");
  const folder = path.join(home, "sessions", id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "session.json"), "{}");
  return { store, folder };
}

describe("deleteChat", () => {
  test("announces, closes, then removes the files and the entry", () => {
    const { store, folder } = savedChat("a-1");
    const calls: string[] = [];
    const live: Closable = {
      announceDeleted: () => calls.push("announce"),
      close: () => calls.push("close"),
    };
    deleteChat("a-1", { take: () => live, store });
    expect(calls).toEqual(["announce", "close"]);
    expect(fs.existsSync(folder)).toBe(false);
    expect(store.list(idle)).toEqual([]);
  });

  test("a conversation opened by older code (no announceDeleted) is still deleted", () => {
    const { store, folder } = savedChat("old-1");
    let closed = false;
    // the shape of a conversation created before `announceDeleted` existed: this is what crashed the delete
    const stale = { close: () => (closed = true) } as Closable;
    expect(() =>
      deleteChat("old-1", { take: () => stale, store }),
    ).not.toThrow();
    expect(closed).toBe(true);
    expect(fs.existsSync(folder)).toBe(false);
    expect(store.list(idle)).toEqual([]);
  });

  test("a conversation that fails to announce or to close does not stop the deletion", () => {
    const { store, folder } = savedChat("bad-1");
    const broken: Closable = {
      announceDeleted: () => {
        throw new Error("announce failed");
      },
      close: () => {
        throw new Error("close failed");
      },
    };
    expect(() =>
      deleteChat("bad-1", { take: () => broken, store }),
    ).not.toThrow();
    expect(fs.existsSync(folder)).toBe(false);
    expect(store.list(idle)).toEqual([]);
  });

  test("a chat that is not open is deleted too", () => {
    const { store, folder } = savedChat("closed-1");
    deleteChat("closed-1", { take: () => undefined, store });
    expect(fs.existsSync(folder)).toBe(false);
  });

  test("when the files cannot be removed it throws and keeps the entry (the list stays true to the disk)", () => {
    const entries: string[] = [];
    const store = {
      deleteFiles: () => {
        throw new Error("EACCES");
      },
      remove: (id: string) => void entries.push(id),
    };
    expect(() => deleteChat("x-1", { take: () => undefined, store })).toThrow(
      "EACCES",
    );
    expect(entries).toEqual([]);
  });
});
