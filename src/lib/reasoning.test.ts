import { describe, expect, test } from "bun:test";
import {
  classifyReasoningStart,
  ReasoningFilter,
  withoutOpaqueReasoning,
} from "./reasoning";

// The shape of what SubQ sent: rt1.0. then base64, ending in padding (a long one is ~20k characters)
const token = (n = 400) =>
  `rt1.0.${"qKNhISv2dKXgLANBDma8kqbM0nbkacrRZsBdst6w+/".repeat(Math.ceil(n / 44)).slice(0, n - 1)}=`;

describe("classifyReasoningStart", () => {
  test("recognizes an opaque token", () => {
    expect(classifyReasoningStart(token())).toBe("opaque");
    expect(classifyReasoningStart("rt1.0.K7ybVfZL")).toBe("opaque");
    expect(classifyReasoningStart("  \nrt2.1.AbCdEfGhIj")).toBe("opaque");
  });

  test("ordinary reasoning is text, including words that begin with r", () => {
    for (const s of [
      "We need to explain",
      "The user asks",
      "reasoning about it",
      "right, so",
      "Let me think about rt1.0 as a version",
    ])
      expect(classifyReasoningStart(s)).toBe("text");
  });

  test("a start too short to tell is unknown", () => {
    for (const s of ["r", "rt", "rt1", "rt1.", "rt1.0", "rt1.0.", "rt1.0.AbC"])
      expect(classifyReasoningStart(s)).toBe("unknown");
  });
});

describe("ReasoningFilter", () => {
  const run = (pieces: string[]) => {
    const f = new ReasoningFilter();
    let shown = "";
    let hidingBegan = 0;
    for (const p of pieces) {
      const r = f.push(p);
      shown += r.show;
      if (r.becameHidden) hidingBegan++;
    }
    return { shown: shown + f.flush(), hidden: f.hidden, hidingBegan };
  };

  test("readable reasoning passes through unchanged, however it is cut", () => {
    expect(run(["We", " need", " to", " explain"])).toEqual({
      shown: "We need to explain",
      hidden: false,
      hidingBegan: 0,
    });
    expect(run(["The user asks"]).shown).toBe("The user asks");
  });

  test("an opaque token delivered in one piece is hidden", () => {
    expect(run([token(2000)])).toEqual({
      shown: "",
      hidden: true,
      hidingBegan: 1,
    });
  });

  test("an opaque token cut into many small pieces, even from its first letters, is hidden", () => {
    const t = token(300);
    const pieces = t.match(/[\s\S]{1,3}/g) ?? [];
    expect(run(pieces)).toEqual({ shown: "", hidden: true, hidingBegan: 1 });
  });

  test("a reasoning that really starts with 'r' is released once it is clear", () => {
    expect(run(["r", "ight", ", so"]).shown).toBe("right, so");
  });

  test("a reply that ends while the start is still unclear releases what it held", () => {
    expect(run(["r"])).toEqual({ shown: "r", hidden: false, hidingBegan: 0 });
  });

  test("readable reasoning that is followed by an opaque token keeps the words and hides the token", () => {
    const r = run(["We think about it. ", token(500), "more", " text"]);
    expect(r.shown).toBe("We think about it. ");
    expect(r.hidden).toBe(true);
    expect(r.hidingBegan).toBe(1);
  });
});

describe("withoutOpaqueReasoning (saved history)", () => {
  test("a reply whose whole reasoning is a token has nothing readable, and says so", () => {
    expect(withoutOpaqueReasoning(token(19_618))).toEqual({
      text: "",
      hidden: true,
    });
  });

  test("readable reasoning is returned as is", () => {
    expect(withoutOpaqueReasoning("The user asks about attention.")).toEqual({
      text: "The user asks about attention.",
      hidden: false,
    });
  });

  test("words followed by a token keep the words", () => {
    expect(withoutOpaqueReasoning(`First, think. ${token(300)}`)).toEqual({
      text: "First, think.",
      hidden: true,
    });
  });
});
