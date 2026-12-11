import { describe, expect, test } from "bun:test";
import { LIVE_TAIL, liveFromDelta } from "./research-live";

describe("liveFromDelta", () => {
  test("the text so far, and the reasoning when it is words", () => {
    expect(
      liveFromDelta({
        partialText: "Let me search first. ",
        partialThinking: "We need to compare prices.",
      }),
    ).toEqual({
      text: "Let me search first.",
      thinking: "We need to compare prices.",
    });
    expect(liveFromDelta({ partialText: "hello" })).toEqual({ text: "hello" });
    expect(liveFromDelta({ partialThinking: "hmm" })).toEqual({
      thinking: "hmm",
    });
  });

  test("nothing yet is nothing: undefined, so the page keeps what it had", () => {
    expect(liveFromDelta({})).toBeUndefined();
    expect(
      liveFromDelta({ partialText: "  \n ", partialThinking: "" }),
    ).toBeUndefined();
  });

  test("only the end of a long text is kept, with a mark that there was more before it", () => {
    const long = `${"a".repeat(5000)}THE END`;
    const live = liveFromDelta({
      partialText: long,
      partialThinking: `${"b ".repeat(2000)}LAST WORDS`,
    });
    expect(live?.text?.length).toBe(LIVE_TAIL.text + 1);
    expect(live?.text?.startsWith("…")).toBe(true);
    expect(live?.text?.endsWith("THE END")).toBe(true);
    expect(live?.thinking?.endsWith("LAST WORDS")).toBe(true);
    expect(live?.thinking?.length).toBe(LIVE_TAIL.thinking + 1);
  });

  test("reasoning SubQ encrypted never shows, not even the first pieces of the token while it arrives", () => {
    const token = `rt1.0.${"qKNhISv2dKXgLANBDma8kqbM0nbkacrRZsBdst6w".repeat(5)}`;
    for (const piece of [
      "r",
      "rt",
      "rt1.",
      "rt1.0",
      "rt1.0.qKN",
      token,
      token.slice(0, 60),
    ])
      expect(liveFromDelta({ partialThinking: piece })).toBeUndefined();
    // the words are still shown when the text is real, and the token never rides along
    expect(
      liveFromDelta({ partialText: "The answer.", partialThinking: token }),
    ).toEqual({ text: "The answer." });
  });

  test("reasoning that merely starts with an r is words", () => {
    expect(
      liveFromDelta({ partialThinking: "Right, so first the pricing." }),
    ).toEqual({ thinking: "Right, so first the pricing." });
  });
});
