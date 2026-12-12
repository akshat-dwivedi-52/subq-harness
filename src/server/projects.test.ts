import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createChatStore } from "./chats";
import { createProjectStore, ProjectError } from "./projects";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "subq-proj-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

describe("adding a project", () => {
  test("a folder becomes a project named after it, saved for next time; the same folder (even through a link) is the same project", () => {
    const home = tmp();
    const folder = tmp();
    const store = createProjectStore(home);
    const p = store.add(folder);
    expect(p.name).toBe(path.basename(folder));
    expect(p.path).toBe(fs.realpathSync(folder));
    expect(p.id).toMatch(/^p-/);
    const link = path.join(tmp(), "link");
    fs.symlinkSync(folder, link);
    expect(store.add(link).id).toBe(p.id);
    expect(
      createProjectStore(home)
        .list()
        .map((x) => x.id),
    ).toEqual([p.id]);
    expect(store.get(p.id)?.path).toBe(p.path);
  });
  test("a name can be given, and is kept short", () => {
    const store = createProjectStore(tmp());
    expect(store.add(tmp(), "  My   app ").name).toBe("My app");
    expect(() => store.add(tmp(), "x".repeat(200))).toThrow(ProjectError);
  });
  test("what cannot be a project is refused with a reason: not absolute, missing, a file, the top of the disk", () => {
    const store = createProjectStore(tmp());
    const file = path.join(tmp(), "f.txt");
    fs.writeFileSync(file, "x");
    expect(() => store.add("relative/dir")).toThrow(/absolute/);
    expect(() => store.add("/no/such/folder/anywhere")).toThrow(/no folder/);
    expect(() => store.add(file)).toThrow(/is a file/);
    expect(() => store.add("/")).toThrow(/top of the disk/);
    expect(() => store.add("")).toThrow(ProjectError);
  });
  test("~ means the home folder", () => {
    const store = createProjectStore(tmp());
    expect(store.add("~").path).toBe(fs.realpathSync(os.homedir()));
  });
});

describe("forgetting a project", () => {
  test("only the project goes: its folder and files stay", () => {
    const folder = tmp();
    fs.writeFileSync(path.join(folder, "keep.txt"), "x");
    const store = createProjectStore(tmp());
    const p = store.add(folder);
    expect(store.remove(p.id)).toBe(true);
    expect(store.remove(p.id)).toBe(false);
    expect(store.get(p.id)).toBeUndefined();
    expect(fs.existsSync(path.join(folder, "keep.txt"))).toBe(true);
  });
});

describe("the folder browser", () => {
  test("lists sub-folders by name (no files, hidden ones only when asked), with the way up", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "b"));
    fs.mkdirSync(path.join(root, "A"));
    fs.mkdirSync(path.join(root, ".hidden"));
    fs.writeFileSync(path.join(root, "file.txt"), "x");
    const store = createProjectStore(tmp());
    const view = store.browse(root);
    expect(view.folders.map((f) => f.name)).toEqual(["A", "b"]);
    expect(view.parent).toBe(path.dirname(fs.realpathSync(root)));
    expect(store.browse(root, true).folders.map((f) => f.name)).toEqual([
      ".hidden",
      "A",
      "b",
    ]);
    expect(store.browse("/").parent).toBeNull();
  });
  test("starts at the home folder, and refuses a path that is not a folder", () => {
    const store = createProjectStore(tmp());
    expect(store.browse().path).toBe(fs.realpathSync(os.homedir()));
    expect(() => store.browse("/no/such/place")).toThrow(ProjectError);
  });
});

describe("a chat remembers its project", () => {
  test("the first message records it, later ones keep it, and a chat that is not saved is told apart from one without a project", () => {
    const store = createChatStore(tmp());
    expect(store.projectOf("c-new")).toBeUndefined();
    store.recordMessage("c-in", "hello", [], "p-12345678");
    store.recordMessage("c-in", "again", [], "p-other-one");
    store.recordMessage("c-out", "hello");
    expect(store.projectOf("c-in")).toBe("p-12345678");
    expect(store.projectOf("c-out")).toBeNull();
    const list = store.list({ isLive: () => true, isBusy: () => false });
    expect(Object.fromEntries(list.map((c) => [c.id, c.projectId]))).toEqual({
      "c-in": "p-12345678",
      "c-out": null,
    });
  });
});
