import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Agent, fauxProvider, setConfigs } from "agent-accelerator";
import { createChatStore } from "./chats";
import { researchFile } from "./research-log";

let home: string;
// The SDK downloads its model catalog on first use; these tests must not need the network.
beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-chats-"));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

const idle = { isLive: () => false, isBusy: () => false };
const indexFile = () => path.join(home, "harness", "chats.json");

// A real SDK-saved conversation (scripted model: no network), as a chat from before the index existed.
async function saveLegacyChat(id: string, firstMessage: string): Promise<void> {
  const faux = fauxProvider(["ok"]);
  const agent = new Agent({
    ...faux.config,
    home,
    persist: { dir: path.join(home, "sessions") },
    sessionId: id,
  });
  try {
    await agent.run(firstMessage);
  } finally {
    agent.close();
  }
}

describe("chat index", () => {
  test("the first message creates and names the chat; later ones keep the name", () => {
    const store = createChatStore(home);
    store.recordMessage("a", "How do tides work?");
    store.recordMessage("a", "And the moon?");
    const [only] = store.list(idle);
    expect(only).toMatchObject({
      id: "a",
      title: "How do tides work?",
      pinned: false,
      busy: false,
    });
  });

  test("rename keeps the new name; bad names and unknown chats are refused", () => {
    const store = createChatStore(home);
    store.recordMessage("a", "first");
    expect(store.rename("a", "  Tides   notes ")).toBe(true);
    expect(store.rename("a", "   ")).toBe(false);
    expect(store.rename("missing", "x")).toBe(false);
    store.recordMessage("a", "another message"); // must not rename it back
    expect(store.list(idle)[0]?.title).toBe("Tides notes");
  });

  test("pinned chats come first (latest pin on top), the rest newest first", async () => {
    const store = createChatStore(home);
    for (const id of ["a", "b", "c", "d"]) {
      store.recordMessage(id, id);
      await Bun.sleep(5);
    }
    store.setPinned("a", true);
    await Bun.sleep(5);
    store.setPinned("c", true);
    expect(store.list(idle).map((c) => [c.id, c.pinned])).toEqual([
      ["c", true],
      ["a", true],
      ["d", false],
      ["b", false],
    ]);
    store.setPinned("c", false);
    expect(store.list(idle)[0]?.id).toBe("a");
    expect(store.setPinned("missing", true)).toBe(false);
  });

  test("touch moves a chat to the top, and never brings back one that was removed", async () => {
    const store = createChatStore(home);
    store.recordMessage("a", "a");
    await Bun.sleep(5);
    store.recordMessage("b", "b");
    await Bun.sleep(5);
    store.touch("a");
    expect(store.list(idle).map((c) => c.id)).toEqual(["a", "b"]);
    store.remove("a");
    store.touch("a");
    expect(store.list(idle).map((c) => c.id)).toEqual(["b"]);
  });

  test("a chat saved before the index existed is found and named from its first message", async () => {
    await saveLegacyChat("legacy-1", "What is a pelican?");
    const store = createChatStore(home);
    const [chat] = store.list(idle);
    expect(chat).toMatchObject({
      id: "legacy-1",
      title: "What is a pelican?",
      pinned: false,
    });
    expect(chat?.updatedAt).toBeGreaterThan(0);
    expect(
      JSON.parse(fs.readFileSync(indexFile(), "utf8")).chats["legacy-1"].title,
    ).toBe("What is a pelican?");
  });

  test("a blank chat (a folder with only its lock) is not a chat", () => {
    fs.mkdirSync(path.join(home, "sessions", "blank-1"), { recursive: true });
    fs.writeFileSync(path.join(home, "sessions", "blank-1", ".lock"), "{}");
    expect(createChatStore(home).list(idle)).toEqual([]);
  });

  test("a chat whose files are gone is dropped, unless it is brand new or open", () => {
    const store = createChatStore(home);
    store.recordMessage("young", "just sent"); // files not written yet: must survive
    store.recordMessage("old", "sent long ago");
    store.recordMessage("open", "sent long ago, but open");
    const file = JSON.parse(fs.readFileSync(indexFile(), "utf8"));
    file.chats.old.updatedAt = Date.now() - 10 * 60_000;
    file.chats.open.updatedAt = Date.now() - 10 * 60_000;
    fs.writeFileSync(indexFile(), JSON.stringify(file));
    const ids = store
      .list({ isLive: (id) => id === "open", isBusy: () => false })
      .map((c) => c.id);
    expect(ids.sort()).toEqual(["open", "young"]);
  });

  test("busy comes from the server's open conversations", () => {
    const store = createChatStore(home);
    store.recordMessage("a", "a");
    store.recordMessage("b", "b");
    const busy = store.list({ isLive: () => true, isBusy: (id) => id === "b" });
    expect(busy.find((c) => c.id === "b")?.busy).toBe(true);
    expect(busy.find((c) => c.id === "a")?.busy).toBe(false);
  });

  test("deleting removes the saved conversation and the entry", async () => {
    await saveLegacyChat("gone-1", "bye");
    const store = createChatStore(home);
    expect(store.list(idle)).toHaveLength(1);
    store.deleteFiles("gone-1");
    store.remove("gone-1");
    expect(fs.existsSync(path.join(home, "sessions", "gone-1"))).toBe(false);
    expect(store.list(idle)).toEqual([]);
  });

  test("deleting a chat also removes what its research did", async () => {
    await saveLegacyChat("gone-2", "bye");
    const file = researchFile(home, "gone-2");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    const store = createChatStore(home);
    store.deleteFiles("gone-2");
    expect(fs.existsSync(file)).toBe(false);
  });

  test("ids that could leave the sessions folder cannot be deleted", () => {
    expect(() => createChatStore(home).deleteFiles("../outside")).toThrow();
  });

  test("a damaged index is set aside and rebuilt from the saved conversations", async () => {
    await saveLegacyChat("keep-1", "still here");
    fs.mkdirSync(path.join(home, "harness"), { recursive: true });
    fs.writeFileSync(indexFile(), "{ this is not json");
    const list = createChatStore(home).list(idle);
    expect(list.map((c) => c.title)).toEqual(["still here"]);
    expect(
      fs
        .readdirSync(path.join(home, "harness"))
        .some((f) => f.startsWith("chats.json.corrupt-")),
    ).toBe(true);
  });
});
