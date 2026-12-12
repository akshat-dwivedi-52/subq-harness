import { describe, expect, test } from "bun:test";
import { cleanTitle, groupChats, isConversationId, titleFrom } from "./chats";
import type { ChatSummary } from "./protocol";

const chat = (id: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title: id,
  pinned: false,
  pinnedAt: null,
  projectId: null,
  createdAt: 0,
  updatedAt: 0,
  busy: false,
  ...over,
});

describe("titleFrom", () => {
  test("is the first message on one line", () => {
    expect(titleFrom("  Explain\n  sub-quadratic   attention ")).toBe(
      "Explain sub-quadratic attention",
    );
  });
  test("long messages are cut at a word with an ellipsis", () => {
    const title = titleFrom("word ".repeat(40));
    expect(title.length).toBeLessThanOrEqual(61);
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toMatch(/\s…$/);
  });
  test("a message with only a file is named after the file; nothing at all is 'New chat'", () => {
    expect(titleFrom("", [{ name: "notes.txt", kind: "text" }])).toBe(
      "notes.txt",
    );
    expect(titleFrom("   ")).toBe("New chat");
  });
});

describe("cleanTitle", () => {
  test("collapses whitespace and control characters", () => {
    expect(cleanTitle("  my\tchat \n name  ")).toBe("my chat name");
  });
  test("refuses empty, over-long and non-string names", () => {
    expect(cleanTitle("   ")).toBeUndefined();
    expect(cleanTitle("x".repeat(121))).toBeUndefined();
    expect(cleanTitle("x".repeat(120))).toBe("x".repeat(120));
    expect(cleanTitle(42)).toBeUndefined();
  });
});

describe("isConversationId", () => {
  test("accepts the SDK's session ids and refuses anything that could leave the folder", () => {
    expect(isConversationId("c-3f2a9d1e-1111-2222-3333-444455556666")).toBe(
      true,
    );
    for (const bad of [
      "",
      "../x",
      "a/b",
      "-x",
      ".hidden",
      "x".repeat(65),
      5,
      null,
    ])
      expect(isConversationId(bad)).toBe(false);
  });
});

describe("groupChats", () => {
  // Wednesday 10 December 2025, 15:30 local time
  const now = new Date(2025, 11, 10, 15, 30).getTime();
  const at = (daysAgo: number, hour = 12) =>
    new Date(2025, 11, 10 - daysAgo, hour).getTime();

  test("pinned first (most recently pinned on top), then days, newest first, empty groups left out", () => {
    const groups = groupChats(
      [
        chat("old", { updatedAt: at(90) }),
        chat("today-early", { updatedAt: at(0, 8) }),
        chat("today-late", { updatedAt: at(0, 14) }),
        chat("yesterday", { updatedAt: at(1) }),
        chat("five-days", { updatedAt: at(5) }),
        chat("three-weeks", { updatedAt: at(20) }),
        chat("pinned-a", { pinned: true, pinnedAt: 100, updatedAt: at(50) }),
        chat("pinned-b", { pinned: true, pinnedAt: 200, updatedAt: at(60) }),
      ],
      now,
    );
    expect(groups.map((g) => [g.label, g.chats.map((c) => c.id)])).toEqual([
      ["Pinned", ["pinned-b", "pinned-a"]],
      ["Today", ["today-late", "today-early"]],
      ["Yesterday", ["yesterday"]],
      ["Previous 7 days", ["five-days"]],
      ["Previous 30 days", ["three-weeks"]],
      ["Older", ["old"]],
    ]);
  });

  test("a pinned chat is listed once, in Pinned only", () => {
    const groups = groupChats(
      [chat("p", { pinned: true, pinnedAt: 1, updatedAt: at(0) })],
      now,
    );
    expect(groups.map((g) => g.label)).toEqual(["Pinned"]);
  });

  test("nothing in, nothing out", () => {
    expect(groupChats([], now)).toEqual([]);
  });
});
