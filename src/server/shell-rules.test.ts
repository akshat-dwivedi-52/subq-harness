import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { derivePrefix } from "./permission-rules";
import { AUTO_PROGRAMS, classifyCommand, READ_ONLY } from "./shell-rules";

let base = "";
let root = "";

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "subq-rules-")));
  root = path.join(base, "project");
  fs.mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), "{}\n");
  fs.writeFileSync(path.join(root, "src", "a.ts"), "export {};\n");
  fs.writeFileSync(path.join(base, "secret.txt"), "outside\n");
  // a link inside the project that points outside it
  fs.symlinkSync(path.join(base, "secret.txt"), path.join(root, "leak"));
  fs.symlinkSync(base, path.join(root, "up"));
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const check = (command: string, learned?: (c: string) => boolean) =>
  classifyCommand(command, { root, learned });
const runs = (command: string): void => {
  const got = check(command);
  expect({ command, auto: got.auto, reason: got.reason }).toEqual({
    command,
    auto: true,
    reason: undefined,
  });
};
const asks = (command: string): string => {
  const got = check(command);
  expect({ command, auto: got.auto }).toEqual({ command, auto: false });
  return got.reason ?? "";
};

describe("commands that run without asking", () => {
  test("plain reads inside the project", () => {
    for (const c of [
      "ls",
      "ls -la",
      "ls -la src",
      "ls src/deep",
      "pwd",
      "cat package.json",
      "cat src/a.ts package.json",
      "head -n 20 src/a.ts",
      "tail -n 5 package.json",
      "wc -l src/a.ts",
      "stat package.json",
      "du -sh src",
      "file package.json",
      "echo hello",
      "printf '%s\\n' hi",
      "diff package.json src/a.ts",
      "sha256sum package.json",
    ])
      runs(c);
  });

  test("searching: grep, rg and find, with quoted patterns", () => {
    for (const c of [
      "grep -rn foo src",
      "grep -rn 'foo bar' .",
      "grep -n foo package.json src/a.ts",
      'grep -rn --include="*.ts" useState src',
      "grep -e foo -e bar src/a.ts",
      "rg foo src",
      "rg --files src",
      "rg -n 'a|b' .",
      "find . -name '*.ts'",
      'find src -type f -name "*.ts" -not -path "*/node_modules/*"',
      "find . -maxdepth 2 -type d",
      "jq .name package.json",
      "jq -r '.scripts' package.json",
    ])
      runs(c);
  });

  test("git, only the commands that read", () => {
    for (const c of [
      "git status",
      "git status --short",
      "git log --oneline -5",
      "git diff",
      "git diff HEAD~1 -- src/a.ts",
      "git diff main..feature",
      "git show HEAD",
      "git branch",
      "git branch -a",
      "git branch --show-current",
      "git ls-files",
      "git blame src/a.ts",
      "git stash list",
      "git tag -l",
      "git remote -v",
    ])
      runs(c);
  });

  test("pipes and && || ; between commands that are each on the list", () => {
    for (const c of [
      "cat package.json | wc -l",
      "grep -rn foo src | sort | uniq | head -n 5",
      "ls src && cat package.json",
      "ls nothing || echo none",
      "git status; git log -1",
      "ls 2>/dev/null",
      "ls src 2>&1 | head",
      "cat package.json >/dev/null",
      "cat src/a.ts </dev/null",
      "ls;",
      "ls\ncat package.json",
    ])
      runs(c);
  });

  test("cd into a folder of the project, and paths after it are checked from where the shell may be", () => {
    runs("cd src && ls");
    runs("cd src && cat a.ts");
    runs("cd src/deep && ls");
    runs("cd src && git status");
    // a path that climbs is checked from the old folder too (the cd might not have happened), and from there it leaves the project
    asks("cd src/deep && ls ..");
    asks("cd src; cat ../package.json");
  });
});

describe("commands that ask", () => {
  test("programs that are not on the list", () => {
    expect(asks("npm test")).toMatch(/npm/);
    for (const c of [
      "bun run build",
      "node script.js",
      "python -c 'print(1)'",
      "curl https://example.com",
      "rm -rf build",
      "mv a b",
      "cp a b",
      "touch x",
      "mkdir x",
      "awk '{print}' package.json",
      "xargs ls",
      "sh -c ls",
      "bash -c ls",
      "env",
      "git checkout main",
      "git commit -m x",
      "git push",
      "git config user.name x",
      "git branch newbranch",
      "git tag v1",
      "git stash",
      "git stash drop",
      "FOO=1 ls",
      "./run.sh",
      "/bin/ls",
    ])
      asks(c);
  });

  test("a part that is not on the list makes the whole line ask", () => {
    asks("ls && rm -rf x");
    asks("cat package.json | sh");
    asks("ls; curl x");
    asks("echo hi | xargs rm");
  });

  test("reaching outside the project", () => {
    expect(asks("cat /etc/passwd")).toMatch(/outside/);
    for (const c of [
      "ls /",
      "ls ..",
      "cat ../secret.txt",
      "cat src/../../secret.txt",
      "grep -r foo /etc",
      "find / -name x",
      "find .. -name x",
      "cd .. && ls",
      "cd / && ls",
      "cd src && cat ../../secret.txt",
      "head -n 1 /etc/hostname",
      "git diff --no-index /etc/hostname package.json",
      "git log -- /etc",
      "grep -f /etc/passwd package.json",
      "grep --file=/etc/passwd package.json",
      "sort -T /tmp package.json",
    ])
      asks(c);
  });

  test("a link inside the project that points outside is not a way out", () => {
    asks("cat leak");
    asks("cat up/secret.txt");
    asks("ls up");
    asks("grep -r outside up");
    asks("cd up && ls");
    runs("ls -l");
  });

  test("a cd that may not happen does not hide a path that escapes", () => {
    // if the cd fails, `..` is the folder above the project
    asks("cd src || cat ../../secret.txt");
    asks("cd src/deep; cat ../../../secret.txt");
    asks("cd nothing && ls");
    asks("cd");
    asks("cd -");
    asks("cd src extra");
  });

  test("expansions and tricks the reader does not follow", () => {
    for (const c of [
      "cat $(echo package.json)",
      "cat `echo package.json`",
      "cat $HOME/x",
      'cat "$HOME/x"',
      "cat ${HOME}/x",
      "cat ~/x",
      "cat ~root/x",
      "echo a > file",
      "echo a >> file",
      "cat < package.json",
      "ls &",
      "ls & ls",
      "(ls)",
      "{ ls; }",
      "cat <(ls)",
      "echo a\\ b",
      "echo hi # comment",
      "cat {a,b}",
      "ls *",
      "cat *.json",
      "grep foo src/*.ts",
      "ls |",
      "| ls",
      "ls &&",
      "&& ls",
      "ls ;; ls",
      "cat 'unfinished",
      'cat "unfinished',
      "cat <<EOF\nx\nEOF",
      "",
      "   ",
    ])
      asks(c);
  });

  test("flags that write, run another program, or follow links out", () => {
    for (const c of [
      "find . -delete",
      "find . -exec cat {} +",
      "find . -execdir ls ;",
      "find . -name x -fprint out.txt",
      "find -L . -name x",
      "find . -follow",
      "sort -o out.txt package.json",
      "sort -ro out.txt package.json",
      "sort --output=out.txt package.json",
      "uniq package.json out.txt",
      "tail -f package.json",
      "tail -F package.json",
      "grep -R foo .",
      "rg --pre cat foo",
      "rg -L foo",
      "rg -z foo",
      "diff -r src src",
      "git diff --output=out.txt",
      "git log --output=out.txt",
      "git diff --ext-diff",
      "git -C / status",
      "git -c core.pager=x log",
    ])
      asks(c);
  });

  test("the reason is a short sentence the person can read", () => {
    expect(asks("npm test")).toContain("not on the list");
    expect(asks("cat $(ls)")).toContain("expansion");
    expect(asks("echo a > f")).toContain("redirect");
    expect(asks("cat ../x")).toContain("outside");
    expect(asks("ls *")).toContain("wildcard");
  });
});

describe("teaching the allow-list", () => {
  test("a command that was allowed 'always' runs on its own, exactly as written", () => {
    const learned = (c: string) => c === "npm test";
    expect(check("npm test", learned)).toMatchObject({
      auto: true,
      source: "learned",
    });
    expect(check("  npm test  ", learned).auto).toBe(true);
    expect(check("npm test --watch", learned).auto).toBe(false);
    expect(check("npm run build", learned).auto).toBe(false);
    expect(check("npm test && rm -rf x", learned).auto).toBe(false);
  });

  test("a built-in command says it is built in", () => {
    expect(check("ls").source).toBe("built-in");
  });

  test("most commands can be taught, but the ones that delete or escalate always ask", () => {
    for (const c of [
      "npm test",
      "bun run build",
      "make",
      "git commit -m 'x'",
      "echo a > file",
      "cat $(ls)",
      "mv a b",
      "touch x",
      "curl https://example.com",
    ])
      expect(check(c).learnable).toBe(true);
    for (const c of [
      "rm -rf build",
      "rm x",
      "sudo ls",
      "ls && rm x",
      "chmod 777 x",
      "chown me x",
      "dd if=a of=b",
      "kill 1",
      "eval ls",
      "echo hi | sudo tee x",
      "git status; rm -rf x",
    ])
      expect(check(c).learnable).toBe(false);
  });

  test("an empty command is not learnable", () => {
    expect(check("").learnable).toBe(false);
  });
});

describe("the list", () => {
  test("is short, sorted, and has nothing that writes or runs other programs", () => {
    expect([...AUTO_PROGRAMS]).toEqual([...AUTO_PROGRAMS].sort());
    for (const bad of [
      "rm",
      "mv",
      "cp",
      "awk",
      "xargs",
      "sh",
      "bash",
      "node",
      "python",
      "curl",
      "env",
      "tee",
      "touch",
      "mkdir",
      "chmod",
      "sudo",
    ])
      expect(AUTO_PROGRAMS).not.toContain(bad);
    expect(AUTO_PROGRAMS.length).toBeLessThan(60);
  });
});

describe("sed", () => {
  test("the plain forms an agent uses to read a file run without asking: print a range, a line, the last line, quit, one substitution", () => {
    for (const line of [
      "sed -n 600,760p src/a.ts",
      "sed -n '600,760p' src/a.ts",
      "sed -n 1p package.json",
      "sed -n '$p' package.json",
      "sed -n '/export/p' src/a.ts",
      "sed -n '/start/,/end/p' src/a.ts",
      "sed -n '5,+3p' src/a.ts",
      "sed 5q src/a.ts",
      "sed -n '3=' src/a.ts",
      "sed '2d' src/a.ts",
      "sed -E 's/a+/b/g' src/a.ts",
      "sed 's|/old|/new|' src/a.ts",
      "sed -n 's/x/y/p' src/a.ts",
      "sed -n -e 10,20p src/a.ts",
      "sed --quiet --expression=10,20p src/a.ts",
      "cat src/a.ts | sed -n 1,5p",
      "grep -n foo src/a.ts | sed -n 1,3p | head -2",
    ])
      runs(line);
  });

  test("everything that can edit or write a file, read another, or run a command still asks", () => {
    for (const line of [
      "sed -i s/a/b/ src/a.ts",
      "sed -i.bak s/a/b/ src/a.ts",
      "sed --in-place s/a/b/ src/a.ts",
      "sed -n -i p src/a.ts",
      "sed -f script.sed src/a.ts",
      "sed -n 'w out.txt' src/a.ts",
      "sed 's/a/b/w out.txt' src/a.ts",
      "sed 's/a/b/e' src/a.ts",
      "sed '1e echo hi' src/a.ts",
      "sed '1r other.txt' src/a.ts",
      "sed '1R other.txt' src/a.ts",
      "sed -n '1p;2p' src/a.ts",
      "sed -n '1{p}' src/a.ts",
      "sed -e 1p -e 2p src/a.ts",
      "sed",
      "sed -n",
    ]) {
      const got = check(line);
      expect({ line, auto: got.auto }).toEqual({ line, auto: false });
    }
  });

  test("its files stay inside the project, links followed, like every other program's", () => {
    asks("sed -n 1p ../secret.txt");
    asks("sed -n 1p /etc/passwd");
    asks("sed -n 1p leak");
    asks("sed -n 1p up/secret.txt");
    runs("sed -n 1p src/deep/../a.ts");
  });

  test("a refusal says why, and a permission for sed does not lift it (it is a known program)", () => {
    expect(asks("sed -i s/a/b/ src/a.ts")).toContain("can edit or write files");
    expect(asks("sed 's/a/b/w out' src/a.ts")).toContain(
      "can write files or run commands",
    );
    const lifted = classifyCommand("sed -i s/a/b/ src/a.ts", {
      root,
      allowed: () => true,
    });
    expect(lifted.auto).toBe(false);
    // so only the exact line can be remembered, never `sed` as words
    expect(lifted.prefixes).toBeUndefined();
    expect(lifted.learnable).toBe(true);
  });

  test("`xargs sed` is not taught by the program alone: `xargs sed -n 1p` must not allow `xargs sed -i`", () => {
    expect(derivePrefix(["xargs", "sed", "-n", "1p"], READ_ONLY)).toEqual([
      "xargs",
      "sed",
      "-n",
      "1p",
    ]);
    expect(READ_ONLY.has("sed")).toBe(false);
  });
});
