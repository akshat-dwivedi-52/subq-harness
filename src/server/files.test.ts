import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ApprovalRequest, Gate } from "./approvals";
import { createFileTools, diffPreview, FILE_LIMITS } from "./files";

// What the tool's own context gives it: the call's id, who asks, and `stop` (which ends the run by throwing).
class Stopped extends Error {}
const ctx = {
  signal: new AbortController().signal,
  toolCallId: "call-7",
  agentName: "subq",
  stop: (reason: string) => {
    throw new Stopped(reason);
  },
} as never;
// A gate that records every question and answers as the test says.
const asked: ApprovalRequest[] = [];
let allow = true;
const gate: Gate = {
  mode: "manual",
  check: async (req) => {
    asked.push(req);
    return allow;
  },
};
let base: string;
let project: string;
let outside: string;
const tools = () => createFileTools(project, { name: "demo", gate });
const run = async (name: string, args: Record<string, unknown>, t = tools()) =>
  String(await t[name]?.execute(args as never, ctx));
const fails = async (
  name: string,
  args: Record<string, unknown>,
  t = tools(),
) => {
  try {
    await run(name, args, t);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error(`${name} should have failed`);
};

beforeEach(() => {
  asked.length = 0;
  allow = true;
});
beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "subq-files-"));
  project = path.join(base, "project");
  outside = path.join(base, "outside");
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.mkdirSync(path.join(project, "node_modules/pkg"), { recursive: true });
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(
    path.join(project, "src/a.ts"),
    "export const a = 1;\nexport const b = 2;\n",
  );
  fs.writeFileSync(path.join(project, "README.md"), "# Demo\nhello world\n");
  fs.writeFileSync(path.join(project, "node_modules/pkg/x.js"), "hello world");
  fs.writeFileSync(path.join(project, ".git/HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(project, "image.bin"), Buffer.from([1, 2, 0, 3]));
  fs.writeFileSync(path.join(outside, "secret.txt"), "TOP SECRET");
  // links that lead out of the project
  fs.symlinkSync(outside, path.join(project, "door"));
  fs.symlinkSync(
    path.join(outside, "secret.txt"),
    path.join(project, "secret-link.txt"),
  );
  fs.symlinkSync(path.join(outside, "nowhere"), path.join(project, "broken"));
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe("the project folder is the whole world", () => {
  test("paths that climb out or are absolute outside are refused, for every tool", async () => {
    for (const p of [
      "../outside/secret.txt",
      "src/../../outside/secret.txt",
      path.join(outside, "secret.txt"),
      "/etc/passwd",
    ]) {
      expect(await fails("read_file", { path: p })).toMatch(
        /outside the project/,
      );
      expect(await fails("write_file", { path: p, content: "x" })).toMatch(
        /outside the project/,
      );
      expect(await fails("delete_path", { path: p })).toMatch(
        /outside the project/,
      );
    }
    expect(await fails("list_files", { path: ".." })).toMatch(
      /outside the project/,
    );
    expect(
      await fails("move_path", { from: "README.md", to: "../outside/r.md" }),
    ).toMatch(/outside the project/);
    expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe(
      "TOP SECRET",
    );
  });

  test("a link inside the project that points outside is not a door: not for reading, not for writing, not even when it is broken", async () => {
    expect(await fails("read_file", { path: "secret-link.txt" })).toMatch(
      /leads outside/,
    );
    expect(await fails("read_file", { path: "door/secret.txt" })).toMatch(
      /leads outside/,
    );
    expect(
      await fails("write_file", { path: "door/new.txt", content: "x" }),
    ).toMatch(/leads outside/);
    expect(await fails("write_file", { path: "broken", content: "x" })).toMatch(
      /broken link|outside/,
    );
    expect(await fails("list_files", { path: "door" })).toMatch(
      /leads outside/,
    );
    expect(fs.existsSync(path.join(outside, "new.txt"))).toBe(false);
    expect(fs.existsSync(path.join(outside, "nowhere"))).toBe(false);
  });

  test("a path that stays inside works with or without a leading ./ and an absolute path to a file inside the project works too", async () => {
    expect(await run("read_file", { path: "./src/a.ts" })).toContain(
      "export const a",
    );
    expect(
      await run("read_file", {
        path: path.join(fs.realpathSync(project), "src/a.ts"),
      }),
    ).toContain("export const b");
  });
});

describe("reading", () => {
  test("a file is returned with line numbers and its range", async () => {
    const out = await run("read_file", { path: "src/a.ts" });
    expect(out).toContain("src/a.ts (lines 1-2 of 2)");
    expect(out).toContain("1\texport const a = 1;");
  });
  test("a part of a file, and a note on how to read on", async () => {
    const long = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    );
    fs.writeFileSync(path.join(project, "long.txt"), long);
    const out = await run("read_file", {
      path: "long.txt",
      offset: 10,
      limit: 5,
    });
    expect(out).toContain("lines 10-14 of 50");
    expect(out).toContain("read on with offset 15");
    expect(await fails("read_file", { path: "long.txt", offset: 99 })).toMatch(
      /only 50 lines/,
    );
  });
  test("a binary file is not dumped, a folder and a missing file get a clear reason", async () => {
    expect(await run("read_file", { path: "image.bin" })).toMatch(
      /binary file/,
    );
    expect(await fails("read_file", { path: "src" })).toMatch(/is a folder/);
    expect(await fails("read_file", { path: "nope.txt" })).toMatch(/no file/);
  });
});

describe("listing and searching", () => {
  test("a listing shows folders first, marks them, and does not walk .git and node_modules", async () => {
    const out = await run("list_files", {});
    expect(out.split("\n")[0]).toMatch(/\/$|\/ /);
    expect(out).toContain("src/");
    expect(out).toContain("README.md");
    expect(out).toContain("node_modules/  (not listed)");
    const deep = await run("list_files", { depth: 3 });
    expect(deep).toContain("src/a.ts");
    expect(deep).not.toContain("x.js");
  });
  test("a search finds text with file and line, skips node_modules, binaries and honours a glob", async () => {
    const out = await run("search_files", { pattern: "hello" });
    expect(out).toContain("README.md:2: hello world");
    expect(out).not.toContain("node_modules");
    expect(
      await run("search_files", { pattern: "export", glob: "*.ts" }),
    ).toContain("src/a.ts:1:");
    expect(
      await run("search_files", { pattern: "export", glob: "*.md" }),
    ).toMatch(/No matches/);
    expect(
      await run("search_files", { pattern: "HELLO", ignoreCase: true }),
    ).toContain("README.md");
    expect(await fails("search_files", { pattern: "(" })).toMatch(
      /not a valid regular expression/,
    );
  });
  test("a search does not read through a link that leaves the project", async () => {
    expect(
      await run("search_files", { pattern: "SECRET", ignoreCase: true }),
    ).toMatch(/No matches/);
  });
});

describe("changing files", () => {
  test("write creates folders and files, then replaces; edit needs a unique match unless told otherwise", async () => {
    expect(
      await run("write_file", { path: "new/dir/f.txt", content: "one\ntwo\n" }),
    ).toMatch(/Created new\/dir\/f\.txt/);
    expect(
      await run("write_file", {
        path: "new/dir/f.txt",
        content: "one\ntwo\nthree\n",
      }),
    ).toMatch(/Replaced/);
    fs.writeFileSync(path.join(project, "e.txt"), "a a a");
    expect(
      await fails("edit_file", {
        path: "e.txt",
        old_string: "a",
        new_string: "b",
      }),
    ).toMatch(/appears 3 times/);
    expect(
      await fails("edit_file", {
        path: "e.txt",
        old_string: "zzz",
        new_string: "b",
      }),
    ).toMatch(/not found/);
    expect(
      await run("edit_file", {
        path: "e.txt",
        old_string: "a",
        new_string: "b",
        replaceAll: true,
      }),
    ).toMatch(/replaced 3/);
    expect(fs.readFileSync(path.join(project, "e.txt"), "utf8")).toBe("b b b");
    fs.writeFileSync(path.join(project, "u.txt"), "keep this and change that");
    await run("edit_file", {
      path: "u.txt",
      old_string: "change that",
      new_string: "changed",
    });
    expect(fs.readFileSync(path.join(project, "u.txt"), "utf8")).toBe(
      "keep this and changed",
    );
  });
  test("move and delete work inside, refuse to overwrite, and a folder needs recursive", async () => {
    fs.writeFileSync(path.join(project, "m.txt"), "m");
    expect(
      await run("move_path", { from: "m.txt", to: "moved/m2.txt" }),
    ).toMatch(/Moved/);
    expect(fs.existsSync(path.join(project, "moved/m2.txt"))).toBe(true);
    expect(
      await fails("move_path", { from: "moved/m2.txt", to: "README.md" }),
    ).toMatch(/already exists/);
    expect(await fails("delete_path", { path: "moved" })).toMatch(/recursive/);
    expect(
      await run("delete_path", { path: "moved", recursive: true }),
    ).toMatch(/Deleted moved/);
    expect(fs.existsSync(path.join(project, "moved"))).toBe(false);
  });
  test("the project folder itself and the repository's own .git cannot be changed, though .git can be read", async () => {
    expect(await fails("delete_path", { path: ".", recursive: true })).toMatch(
      /project folder itself/,
    );
    expect(
      await fails("write_file", { path: ".git/config", content: "x" }),
    ).toMatch(/inside \.git/);
    expect(
      await fails("edit_file", {
        path: ".git/HEAD",
        old_string: "main",
        new_string: "x",
      }),
    ).toMatch(/inside \.git/);
    expect(
      await fails("delete_path", { path: ".git", recursive: true }),
    ).toMatch(/inside \.git/);
    expect(await run("read_file", { path: ".git/HEAD" })).toContain(
      "refs/heads/main",
    );
  });
  test("an oversized write is refused before anything is written", async () => {
    const big = "x".repeat(FILE_LIMITS.writeBytes + 1);
    expect(
      await fails("write_file", { path: "big.txt", content: big }),
    ).toMatch(/more than/);
    expect(fs.existsSync(path.join(project, "big.txt"))).toBe(false);
  });
});

describe("the read-only set", () => {
  test("only looks: no tool that writes, moves or deletes exists in it", () => {
    const names = Object.keys(createFileTools(project, { readOnly: true }));
    expect(names.sort()).toEqual(["list_files", "read_file", "search_files"]);
    expect(Object.keys(tools()).sort()).toEqual([
      "delete_path",
      "edit_file",
      "list_files",
      "move_path",
      "read_file",
      "search_files",
      "write_file",
    ]);
  });
  test("every description tells the model where the project is", () => {
    for (const t of Object.values(tools()).filter(
      (x) => x.name !== "write_file" || true,
    ))
      expect(t.description).toContain(fs.realpathSync(project));
  });
});

describe("the tools that change things ask first", () => {
  test("each asks once, before acting, with its call, its kind and what it will do", async () => {
    await run("write_file", { path: "ask1.txt", content: "a\nb\n" });
    await run("edit_file", {
      path: "ask1.txt",
      old_string: "a",
      new_string: "A",
    });
    await run("move_path", { from: "ask1.txt", to: "ask2.txt" });
    await run("delete_path", { path: "ask2.txt" });
    expect(asked.map((a) => [a.tool, a.kind])).toEqual([
      ["write_file", "edit"],
      ["edit_file", "edit"],
      ["move_path", "edit"],
      ["delete_path", "delete"],
    ]);
    expect(asked.every((a) => a.callId === "call-7" && a.by === "subq")).toBe(
      true,
    );
    expect(asked[0]?.title).toBe("Create ask1.txt (2 lines)");
    await run("write_file", { path: "one-liner.txt", content: "x" });
    expect(asked.at(-1)?.title).toBe("Create one-liner.txt (1 line)");
    expect(asked[0]?.detail).toContain("+ a");
    expect(asked[1]?.title).toBe("Edit ask1.txt");
    expect(asked[1]?.detail).toBe("- a\n+ A");
    expect(asked[2]?.title).toBe("Move ask1.txt to ask2.txt");
  });

  test("the look-only tools never ask", async () => {
    await run("list_files", {});
    await run("read_file", { path: "README.md" });
    await run("search_files", { pattern: "hello" });
    expect(asked).toHaveLength(0);
  });

  test("a no changes nothing and ends the run with the reason", async () => {
    allow = false;
    fs.writeFileSync(path.join(project, "keep.txt"), "original");
    expect(
      await fails("write_file", { path: "keep.txt", content: "new" }),
    ).toMatch(/declined writing keep\.txt/);
    expect(
      await fails("write_file", { path: "fresh.txt", content: "new" }),
    ).toMatch(/declined/);
    expect(
      await fails("edit_file", {
        path: "keep.txt",
        old_string: "original",
        new_string: "x",
      }),
    ).toMatch(/declined editing/);
    expect(
      await fails("move_path", { from: "keep.txt", to: "moved.txt" }),
    ).toMatch(/declined moving/);
    expect(await fails("delete_path", { path: "keep.txt" })).toMatch(
      /declined deleting/,
    );
    expect(fs.readFileSync(path.join(project, "keep.txt"), "utf8")).toBe(
      "original",
    );
    expect(fs.existsSync(path.join(project, "fresh.txt"))).toBe(false);
    expect(fs.existsSync(path.join(project, "moved.txt"))).toBe(false);
  });

  test("a request that would fail is not asked about: the person is bothered only for what could happen", async () => {
    expect(
      await fails("edit_file", {
        path: "README.md",
        old_string: "nope",
        new_string: "x",
      }),
    ).toMatch(/not found/);
    expect(
      await fails("edit_file", {
        path: "missing.txt",
        old_string: "a",
        new_string: "x",
      }),
    ).toMatch(/no file/);
    expect(await fails("write_file", { path: "src", content: "x" })).toMatch(
      /folder/,
    );
    expect(await fails("delete_path", { path: "nothing-here" })).toMatch(
      /nothing at/,
    );
    expect(await fails("delete_path", { path: "src" })).toMatch(/recursive/);
    expect(
      await fails("move_path", { from: "README.md", to: "src/a.ts" }),
    ).toMatch(/already exists/);
    expect(
      await fails("write_file", { path: "../outside/x.txt", content: "x" }),
    ).toMatch(/outside/);
    expect(await fails("write_file", { path: ".git/x", content: "x" })).toMatch(
      /inside \.git/,
    );
    expect(asked).toHaveLength(0);
  });

  test("a delete says what goes with it, and a folder delete counts its contents", async () => {
    fs.mkdirSync(path.join(project, "bin/sub"), { recursive: true });
    fs.writeFileSync(path.join(project, "bin/a"), "1");
    fs.writeFileSync(path.join(project, "bin/sub/b"), "22");
    await run("delete_path", { path: "bin", recursive: true });
    expect(asked[0]?.title).toBe("Delete bin and everything in it");
    expect(asked[0]?.detail).toMatch(
      /Deletes 2 files in 1 folder, and cannot be undone/,
    );
    fs.writeFileSync(path.join(project, "one.txt"), "123");
    await run("delete_path", { path: "one.txt" });
    expect(asked[1]?.detail).toMatch(/A file of 3 bytes/);
  });

  test("an overwrite shows the start of what is replaced and of what replaces it, long ones cut", async () => {
    fs.writeFileSync(path.join(project, "ow.txt"), "old1\nold2\n");
    await run("write_file", {
      path: "ow.txt",
      content: Array.from({ length: 30 }, (_, i) => `n${i}`).join("\n"),
    });
    expect(asked[0]?.title).toMatch(/^Overwrite ow\.txt \(30 lines\)$/);
    expect(asked[0]?.detail).toContain("- old1");
    expect(asked[0]?.detail).toContain("+ n0");
    expect(asked[0]?.detail).toContain("+ … 18 more lines");
    expect(diffPreview("", "x\ny")).toBe("+ x\n+ y");
  });

  test("a tool that changes files cannot be built without a gate", () => {
    expect(() => createFileTools(project)).toThrow(/approval gate/);
    expect(() => createFileTools(project, { readOnly: true })).not.toThrow();
  });
});
