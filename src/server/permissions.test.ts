import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ApprovalRequest, Gate } from "./approvals";
import {
  derivePrefix,
  formatEntry,
  matchesPrefix,
  parseEntry,
  problemWith,
} from "./permission-rules";
import { createPermissions, PermissionsRejected } from "./permissions";
import { createShellTool } from "./shell";
import { classifyCommand, READ_ONLY } from "./shell-rules";

const prefixOf = (line: string) => derivePrefix(line.split(" "), READ_ONLY);

// the two commands from the report, word for word
const FIRST =
  "find . -type f \\( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.md' -o -name '*.json' -o -name '*.toml' -o -name '*.css' \\) -not -path './.git/*' -not -path './node_modules/*' -not -path './harness/node_modules/*' -not -path './harness/harness/.next/*' -not -path './.agent-accel/*' | sort | xargs wc -l 2>/dev/null | sort -k1 -n -r | head -120";
const SECOND =
  "find src test harness/src harness/app harness/lib website/.vitepress examples docs memory bench -type f \\( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.md' -o -name '*.json' -o -name '*.css' -o -name '*.mjs' \\) 2>/dev/null | grep -v node_modules | sort | xargs wc -l | sort -k1 -n -r | head -150";

let dir: string;
let home: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "subq-perm-")));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-perm-home-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "a.ts"), "one\ntwo\n");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

describe("what 'Always allow' teaches", () => {
  test("a plain read-only program is taught by the program alone, a sub-command tool by its sub-command, a script runner by the script", () => {
    expect(prefixOf("xargs wc -l")).toEqual(["xargs", "wc"]);
    expect(prefixOf("xargs -n 1 -I {} grep -l foo")).toEqual(["xargs", "grep"]);
    expect(prefixOf("tree -L 2")).toEqual(["tree"]);
    expect(prefixOf("git status -s")).toEqual(["git", "status"]);
    expect(prefixOf("bun test src")).toEqual(["bun", "test"]);
    expect(prefixOf("bun run typecheck")).toEqual(["bun", "run", "typecheck"]);
    expect(prefixOf("npm run lint -- --fix")).toEqual(["npm", "run", "lint"]);
    expect(prefixOf("bunx biome check --max-diagnostics=100")).toEqual([
      "bunx",
      "biome",
      "check",
    ]);
    expect(prefixOf("node scripts/build.js --prod")).toEqual([
      "node",
      "scripts/build.js",
    ]);
    expect(prefixOf("bun --version")).toEqual(["bun", "--version"]);
  });

  test("a program that is not known to be read-only is taught with ALL its words, so a permission is never wider than what was seen", () => {
    expect(prefixOf("mv a.txt b.txt")).toEqual(["mv", "a.txt", "b.txt"]);
    expect(prefixOf("sed -i s/a/b/ file")).toEqual([
      "sed",
      "-i",
      "s/a/b/",
      "file",
    ]);
  });

  test("nothing is taught for what deletes, escalates, runs anything or sends data out", () => {
    for (const line of [
      "rm -rf x",
      "sudo ls",
      "chmod 777 x",
      "bash -c ls",
      "sh script.sh",
      "env FOO=1 ls",
      "curl https://example.com",
      "ssh host",
      "node -e 1",
      "bun -e 1",
      "python3 -c 1",
      "xargs rm",
      "xargs sh -c x",
      "xargs",
      "git",
      "bun",
    ])
      expect(prefixOf(line)).toBeNull();
  });
});

describe("the permission list", () => {
  test("entries are command(words), matched word for word from the start", () => {
    expect(parseEntry("command(bun test)")).toEqual(["bun", "test"]);
    expect(parseEntry("bun test")).toBeNull();
    expect(parseEntry("command()")).toBeNull();
    expect(formatEntry(["xargs", "wc"])).toBe("command(xargs wc)");
    expect(matchesPrefix(["bun", "test"], ["bun", "test", "--watch"])).toBe(
      true,
    );
    expect(matchesPrefix(["bun", "test"], ["bun", "run", "test"])).toBe(false);
    expect(matchesPrefix(["git"], ["gitk"])).toBe(false);
    expect(matchesPrefix([], ["ls"])).toBe(false);
  });

  test("what is typed in the settings card is refused when it would allow anything, with the reason", () => {
    expect(problemWith("command(find)")).toBeNull();
    expect(
      problemWith("command(bunx biome check --max-diagnostics=100)"),
    ).toBeNull();
    expect(problemWith("command(xargs wc)")).toBeNull();
    expect(problemWith("find")).toContain("command(program words)");
    expect(problemWith("command(rm)")).toContain("always asks");
    expect(problemWith("command(sudo ls)")).toContain("always asks");
    expect(problemWith("command(bash)")).toContain("run anything");
    expect(problemWith("command(curl)")).toContain("send data out");
    expect(problemWith("command(node -e)")).toContain("runs any code");
    expect(problemWith("command(bun -e)")).toContain("runs any code");
    expect(problemWith("command(xargs)")).toContain("what xargs runs");
    expect(problemWith("command(xargs rm)")).toContain("always asks");
    expect(problemWith("command(ls | rm x)")).toContain("not a plain word");
    expect(problemWith(`command(${"a ".repeat(13)})`)).toContain("more than");
  });

  test("it is kept in the shape the person wrote about, and a second spelling is the same entry", () => {
    const store = createPermissions(home);
    expect(store.list()).toEqual([]);
    expect(
      store.replace([
        "command(  bun   test )",
        "command(bun test)",
        "",
        "command(git status)",
      ]),
    ).toEqual(["command(bun test)", "command(git status)"]);
    expect(JSON.parse(fs.readFileSync(store.file, "utf8"))).toEqual({
      permissions: { allow: ["command(bun test)", "command(git status)"] },
    });
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
    expect(store.matches(["bun", "test", "src"])).toBe(true);
    expect(store.matches(["bun", "run", "test"])).toBe(false);
  });

  test("a bad entry rejects the whole save, names its line, and leaves the saved list as it was", () => {
    const store = createPermissions(home);
    store.replace(["command(tree)"]);
    expect(() =>
      store.replace(["command(ls)", "rm -rf", "command(tree)"]),
    ).toThrow(PermissionsRejected);
    expect(() => store.replace(["command(ls)", "rm -rf"])).toThrow("Line 2");
    expect(() => store.replace("nope")).toThrow("must be a list");
    expect(() => store.replace([5])).toThrow("Entry 1");
    expect(store.list()).toEqual(["command(tree)"]);
  });

  test("teaching adds only what is new and adding is seen at once by another copy of the store", () => {
    const store = createPermissions(home);
    expect(store.add([["xargs", "wc"], ["tree"]])).toBe(2);
    expect(store.add([["xargs", "wc"]])).toBe(0);
    expect(createPermissions(home).matches(["xargs", "wc", "-l"])).toBe(true);
  });

  test("a damaged file is an empty list, not a crash", () => {
    const store = createPermissions(home);
    fs.mkdirSync(path.dirname(store.file), { recursive: true });
    fs.writeFileSync(store.file, "{ not json");
    expect(store.list()).toEqual([]);
    fs.writeFileSync(
      store.file,
      JSON.stringify({ permissions: { allow: [1, "command(tree)", ""] } }),
    );
    expect(store.list()).toEqual(["command(tree)"]);
  });
});

describe("the two commands from the report", () => {
  test("both are understood now (escaped parentheses are plain words), and what stops each from running on its own is only `xargs wc`", () => {
    for (const line of [FIRST, SECOND]) {
      const check = classifyCommand(line, { root: dir });
      expect(check.auto).toBe(false);
      expect(check.reason).toContain("`xargs` is not on the list");
      expect(check.prefixes).toEqual([["xargs", "wc"]]);
    }
  });

  test("teach it once from the first, and the second (a different find, a grep, another head) runs without asking", () => {
    const store = createPermissions(home);
    const first = classifyCommand(FIRST, { root: dir, allowed: store.matches });
    store.add(first.prefixes ?? []);
    for (const line of [FIRST, SECOND]) {
      const check = classifyCommand(line, {
        root: dir,
        allowed: store.matches,
      });
      expect(check.auto).toBe(true);
      expect(check.source).toBe("learned");
    }
  });

  test("through the tool: one question for the first command, 'always' remembers command(xargs wc), and the second runs with no question", async () => {
    const asked: ApprovalRequest[] = [];
    const gate: Gate = {
      mode: "manual",
      check: async (req) => {
        asked.push(req);
        req.remember?.save();
        return true;
      },
    };
    const store = createPermissions(home);
    const bash = createShellTool(dir, gate, "demo", undefined, store).bash;
    const ctx = {
      signal: new AbortController().signal,
      toolCallId: "c",
      agentName: "subq",
      stop: () => {},
    } as never;
    const out1 = String(await bash?.execute({ command: FIRST } as never, ctx));
    expect(asked).toHaveLength(1);
    expect(out1).toContain("Exit code 0");
    expect(store.list()).toEqual(["command(xargs wc)"]);
    const out2 = String(await bash?.execute({ command: SECOND } as never, ctx));
    expect(asked).toHaveLength(1); // not asked again
    expect(out2).toContain("Exit code 0");
    expect(out2).toContain("src/a.ts");
  });

  test("the question says what would be remembered", async () => {
    let label: string | undefined;
    const gate: Gate = {
      mode: "manual",
      check: async (req) => {
        label = req.remember?.label;
        return false;
      },
    };
    const bash = createShellTool(
      dir,
      gate,
      "demo",
      undefined,
      createPermissions(home),
    ).bash;
    const ctx = {
      signal: new AbortController().signal,
      toolCallId: "c",
      agentName: "subq",
      stop: () => {},
    } as never;
    await bash?.execute({ command: FIRST } as never, ctx).catch(() => {});
    expect(label).toBe("command(xargs wc)");
  });
});

describe("a permission never loosens what the rules refuse", () => {
  const store = () => {
    const s = createPermissions(home);
    s.replace([
      "command(find)",
      "command(cat)",
      "command(sort)",
      "command(xargs wc)",
      "command(git push)",
    ]);
    return s;
  };

  test("a known program keeps its own rules: a file outside the project, find -delete, sort -o still ask", () => {
    const s = store();
    for (const line of [
      "cat ../outside.txt",
      "find . -delete",
      "find . -exec cat {} ;",
      "sort -o out.txt in.txt",
    ])
      expect(
        classifyCommand(line, { root: dir, allowed: s.matches }).auto,
      ).toBe(false);
  });

  test("a part the rules refuse for such a reason means the question is remembered as the exact line, not as words", () => {
    const check = classifyCommand("cat ../outside.txt | xargs wc", {
      root: dir,
    });
    expect(check.auto).toBe(false);
    expect(check.prefixes).toBeUndefined();
    expect(check.learnable).toBe(true);
  });

  test("a taught sub-command lifts only that sub-command: git push runs, git commit still asks", () => {
    const s = store();
    expect(
      classifyCommand("git push", { root: dir, allowed: s.matches }).auto,
    ).toBe(true);
    expect(
      classifyCommand("git commit -m x", { root: dir, allowed: s.matches })
        .auto,
    ).toBe(false);
  });

  test("a command that deletes is not offered at all, and a line with a pipe into rm is not rescued by another permission", () => {
    const s = store();
    expect(classifyCommand("rm -rf x", { root: dir }).learnable).toBe(false);
    const piped = classifyCommand("find . | xargs rm", {
      root: dir,
      allowed: s.matches,
    });
    expect(piped.auto).toBe(false);
    expect(piped.learnable).toBe(false);
  });

  test("a part the person must still decide on, such as curl, is remembered as the exact line", () => {
    const check = classifyCommand("curl https://example.com | head -3", {
      root: dir,
    });
    expect(check.auto).toBe(false);
    expect(check.prefixes).toBeUndefined();
    expect(check.learnable).toBe(true);
  });

  test("the escaped parenthesis is only a character: anything else after a backslash is still refused", () => {
    for (const line of ["echo a\\ b", "ls \\;", "echo \\$HOME", "ls \\\\"])
      expect(classifyCommand(line, { root: dir }).reason).toContain("escape");
  });
});

describe("sed through the tool", () => {
  test("the command from the report shape runs with no question and prints the lines; sed -i asks", async () => {
    const asked: ApprovalRequest[] = [];
    const gate: Gate = {
      mode: "manual",
      check: async (req) => {
        asked.push(req);
        return false;
      },
    };
    fs.writeFileSync(path.join(dir, "src", "loop.ts"), "l1\nl2\nl3\nl4\n");
    const bash = createShellTool(
      dir,
      gate,
      "demo",
      undefined,
      createPermissions(home),
    ).bash;
    const ctx = {
      signal: new AbortController().signal,
      toolCallId: "c",
      agentName: "subq",
      stop: (reason: string) => {
        throw new Error(reason);
      },
    } as never;
    const out = String(
      await bash?.execute({ command: "sed -n 2,3p src/loop.ts" } as never, ctx),
    );
    expect(asked).toHaveLength(0);
    expect(out).toContain("Exit code 0");
    expect(out).toContain("l2\nl3");
    expect(out).not.toContain("l4");
    await bash
      ?.execute({ command: "sed -i s/l1/X/ src/loop.ts" } as never, ctx)
      .catch(() => {});
    expect(asked).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, "src", "loop.ts"), "utf8")).toBe(
      "l1\nl2\nl3\nl4\n",
    );
  });
});
