import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_PROMPT_CHARS } from "@/lib/system-prompt";
import {
  createPromptStore,
  PromptRejected,
  type PromptStore,
} from "./prompt-store";
import { SystemPromptError } from "./system-prompt";

let dir: string;
let defaultFile: string;
let store: PromptStore;
const DEFAULT = "You are the default prompt.\n\nTwo paragraphs.\n";
const sha = (file: string) =>
  createHash("sha256").update(fs.readFileSync(file)).digest("hex");

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-prompt-store-"));
  defaultFile = path.join(dir, "SYSTEM-PROMPT.md");
  fs.writeFileSync(defaultFile, DEFAULT);
  store = createPromptStore(path.join(dir, "home"), () => defaultFile);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the person's own system prompt", () => {
  test("with nothing saved the default file is the prompt, and the editor is told the limit", () => {
    expect(store.get()).toEqual({
      text: "You are the default prompt.\n\nTwo paragraphs.",
      custom: false,
      maxChars: MAX_PROMPT_CHARS,
    });
  });

  test("saving writes a file of its own in the data folder and never touches SYSTEM-PROMPT.md (same bytes, same modified time)", () => {
    const hash = sha(defaultFile);
    const modified = fs.statSync(defaultFile).mtimeMs;
    const state = store.save("Answer only in French.\r\n\r\nBe brief.\r\n");
    expect(state).toMatchObject({
      text: "Answer only in French.\n\nBe brief.",
      custom: true,
    });
    expect(store.file).toBe(
      path.join(dir, "home", "harness", "system-prompt.md"),
    );
    expect(fs.readFileSync(store.file, "utf8")).toBe(
      "Answer only in French.\n\nBe brief.\n",
    );
    expect(sha(defaultFile)).toBe(hash);
    expect(fs.statSync(defaultFile).mtimeMs).toBe(modified);
    // and it is what is read next
    expect(store.get().custom).toBe(true);
    expect(store.get().text).toBe("Answer only in French.\n\nBe brief.");
  });

  test("the file is private (0600) and no temporary file is left beside it", () => {
    store.save("Mine.");
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(store.file))).toEqual([
      "system-prompt.md",
    ]);
  });

  test("a second save replaces the first", () => {
    store.save("First.");
    store.save("Second.");
    expect(store.get().text).toBe("Second.");
  });

  test("reset deletes the person's file and the default is the prompt again; SYSTEM-PROMPT.md was never touched", () => {
    const hash = sha(defaultFile);
    store.save("Mine.");
    expect(fs.existsSync(store.file)).toBe(true);
    const state = store.reset();
    expect(fs.existsSync(store.file)).toBe(false);
    expect(state.custom).toBe(false);
    expect(state.text).toBe("You are the default prompt.\n\nTwo paragraphs.");
    expect(sha(defaultFile)).toBe(hash);
  });

  test("a reset with nothing saved is fine", () => {
    expect(store.reset().custom).toBe(false);
    expect(store.reset().custom).toBe(false);
  });

  test("saving the default's own words is the same as the default: nothing is kept apart, so a later edit of SYSTEM-PROMPT.md still counts", () => {
    store.save("Mine.");
    // typed back in, with the editor's line breaks and a blank line at the end
    const state = store.save(
      "You are the default prompt.\r\n\r\nTwo paragraphs.\r\n\r\n",
    );
    expect(state.custom).toBe(false);
    expect(fs.existsSync(store.file)).toBe(false);
    fs.writeFileSync(defaultFile, "A new default.\n");
    expect(store.get().text).toBe("A new default.");
  });

  test("a prompt of its own is not moved by a later edit of the default", () => {
    store.save("Mine.");
    fs.writeFileSync(defaultFile, "A new default.\n");
    expect(store.get()).toMatchObject({ text: "Mine.", custom: true });
  });

  test("what cannot be a prompt is refused with a message, and what was saved is left as it was", () => {
    store.save("Keep me.");
    for (const bad of [
      "",
      "  \n ",
      undefined,
      42,
      null,
      "a".repeat(MAX_PROMPT_CHARS + 1),
    ]) {
      expect(() => store.save(bad)).toThrow(PromptRejected);
    }
    expect(() => store.save("")).toThrow("Reset to default system prompt");
    expect(store.get().text).toBe("Keep me.");
  });

  test("a prompt of exactly the longest allowed length is saved", () => {
    const state = store.save("x".repeat(MAX_PROMPT_CHARS));
    expect(state.text).toHaveLength(MAX_PROMPT_CHARS);
    expect(state.custom).toBe(true);
  });

  test("without the default file there is still a prompt once one is saved; with neither, the error says how to fix it", () => {
    fs.rmSync(defaultFile);
    expect(() => store.get()).toThrow(SystemPromptError);
    expect(store.save("Mine alone.")).toMatchObject({
      text: "Mine alone.",
      custom: true,
    });
    expect(store.get().text).toBe("Mine alone.");
    // a reset would leave the app with no prompt at all: it refuses, says how to fix the default, and keeps what the person wrote
    expect(() => store.reset()).toThrow("git checkout SYSTEM-PROMPT.md");
    expect(fs.existsSync(store.file)).toBe(true);
    expect(store.get().text).toBe("Mine alone.");
  });

  test("a file the person broke by hand is not used and is reported; the default is in use", () => {
    store.save("Mine.");
    fs.writeFileSync(store.file, "\n\n");
    const state = store.get();
    expect(state.custom).toBe(false);
    expect(state.text).toBe("You are the default prompt.\n\nTwo paragraphs.");
    expect(state.problem).toContain("is empty");
  });
});
