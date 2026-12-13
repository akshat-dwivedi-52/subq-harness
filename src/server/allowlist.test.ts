import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAllowlist, MAX_RULES } from "./allowlist";

let home = "";
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-allow-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
const fileOf = () => path.join(home, "harness", "allowlist.json");

describe("the commands the person allowed", () => {
  test("a rule is remembered, exactly as written, and survives a new store over the same folder", () => {
    const rules = createAllowlist(home).forProject("p-1");
    expect(rules.has("npm test")).toBe(false);
    expect(rules.add("  npm test  ")).toBe(true);
    expect(rules.has("npm test")).toBe(true);
    expect(rules.has("npm test ")).toBe(true);
    expect(rules.has("npm test --watch")).toBe(false);
    // a fresh object over the same file (a restart, or another copy of the module)
    expect(createAllowlist(home).forProject("p-1").list()).toEqual([
      "npm test",
    ]);
  });

  test("rules belong to one project", () => {
    const store = createAllowlist(home);
    store.forProject("p-1").add("make");
    expect(store.forProject("p-1").has("make")).toBe(true);
    expect(store.forProject("p-2").has("make")).toBe(false);
  });

  test("adding twice keeps one, removing forgets it, and dropping a project forgets all of its rules", () => {
    const store = createAllowlist(home);
    const rules = store.forProject("p-1");
    expect(rules.add("make")).toBe(true);
    expect(rules.add("make")).toBe(false);
    expect(rules.add("make test")).toBe(true);
    expect(rules.remove("make")).toBe(true);
    expect(rules.remove("make")).toBe(false);
    expect(rules.list()).toEqual(["make test"]);
    store.dropProject("p-1");
    expect(rules.list()).toEqual([]);
  });

  test("empty commands and too many rules are refused", () => {
    const rules = createAllowlist(home).forProject("p-1");
    expect(rules.add("   ")).toBe(false);
    for (let i = 0; i < MAX_RULES; i++)
      expect(rules.add(`cmd ${i}`)).toBe(true);
    expect(rules.add("one more")).toBe(false);
    expect(rules.list()).toHaveLength(MAX_RULES);
  });

  test("a damaged or foreign file is read as no rules, and is not trusted blindly", () => {
    fs.mkdirSync(path.dirname(fileOf()), { recursive: true });
    fs.writeFileSync(fileOf(), "{ not json");
    expect(createAllowlist(home).forProject("p-1").list()).toEqual([]);
    fs.writeFileSync(
      fileOf(),
      JSON.stringify({
        "p-1": ["ok", 7, "", null, "fine"],
        "p-2": "nope",
        "p-3": 5,
      }),
    );
    const store = createAllowlist(home);
    expect(store.forProject("p-1").list()).toEqual(["ok", "fine"]);
    expect(store.forProject("p-2").list()).toEqual([]);
    fs.writeFileSync(fileOf(), JSON.stringify(["a"]));
    expect(createAllowlist(home).forProject("p-1").list()).toEqual([]);
  });

  test("the file is private to the person", () => {
    createAllowlist(home).forProject("p-1").add("make");
    expect(fs.statSync(fileOf()).mode & 0o777).toBe(0o600);
  });
});
