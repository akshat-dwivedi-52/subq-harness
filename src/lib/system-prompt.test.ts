import { describe, expect, test } from "bun:test";
import {
  checkPrompt,
  MAX_PROMPT_CHARS,
  normalizePrompt,
} from "./system-prompt";

// the byte-order mark some editors put at the start of a file (as a code point: it is invisible when written out)
const BOM = String.fromCharCode(0xfeff);

describe("normalizePrompt", () => {
  test("drops only what an editor adds by itself: the byte-order mark, Windows line breaks and the blank space at the end", () => {
    expect(normalizePrompt(`${BOM}One.\r\nTwo.\rThree.  \r\n\r\n\n`)).toBe(
      "One.\nTwo.\nThree.",
    );
  });

  test("blank lines, indentation, Markdown and blank space at the start are the author's and stay", () => {
    const text = "\n  # Title\n\n- item\n    nested\n\n```ts\nx\n```";
    expect(normalizePrompt(text)).toBe(text);
  });
});

describe("checkPrompt", () => {
  test("gives the text that would be saved, normalised", () => {
    expect(checkPrompt("Answer in French.\r\n\r\n")).toEqual({
      ok: true,
      text: "Answer in French.",
    });
  });

  test("refuses what is not text, and an empty prompt or one of blank space, with a way out", () => {
    for (const bad of [undefined, null, 5, {}, ["a"]]) {
      const result = checkPrompt(bad);
      expect(result.ok).toBe(false);
    }
    for (const empty of ["", "   ", "\n\n\t \r\n"]) {
      const result = checkPrompt(empty);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toContain(
        "Reset to default system prompt",
      );
    }
  });

  test("the longest allowed is exactly the limit, counted after normalising (a Windows line break is one character)", () => {
    expect(checkPrompt("a".repeat(MAX_PROMPT_CHARS)).ok).toBe(true);
    const over = checkPrompt("a".repeat(MAX_PROMPT_CHARS + 1));
    expect(over.ok).toBe(false);
    expect(!over.ok && over.error).toContain("20,001");
    expect(!over.ok && over.error).toContain("20,000");
    // 10,000 lines joined by Windows line breaks are 19,999 characters once each break counts as one (on the wire they are 29,998)
    expect(checkPrompt("a\r\n".repeat(9_999).concat("a")).ok).toBe(true);
  });
});
