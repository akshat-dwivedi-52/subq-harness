// Pure helpers for the list of saved chats. No server imports, so the sidebar (browser) and the chat index (server) share them.
import type { AttachmentInfo, ChatSummary } from "./protocol";

/** Ids become folder names under .agent-accel/sessions, so they follow the SDK's own rule for session ids. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const isConversationId = (value: unknown): value is string =>
  typeof value === "string" && ID.test(value);

export const TITLE_MAX = 120;
const AUTO_TITLE_MAX = 60;

/** The title a chat gets from its first message: one line, at most 60 characters, cut at a word. In: the message text and its files, out: the title. */
export function titleFrom(
  text: string,
  attachments: readonly AttachmentInfo[] = [],
): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return attachments[0] ? attachments[0].name : "New chat";
  if (line.length <= AUTO_TITLE_MAX) return line;
  const cut = line.slice(0, AUTO_TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A name typed by the person: whitespace collapsed, 1 to 120 characters, no control characters. Out: the clean name, or undefined when it is not acceptable. */
export function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // Control characters (tabs, newlines, escapes) become spaces; then runs of whitespace collapse to one.
  const printable = Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? " " : char;
  }).join("");
  const title = printable.replace(/\s+/g, " ").trim();
  return title.length >= 1 && title.length <= TITLE_MAX ? title : undefined;
}

export interface ChatGroup {
  key: string;
  label: string;
  chats: ChatSummary[];
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Sorts the list the way the sidebar shows it: pinned chats first (most recently pinned on top), then the rest newest first, split into Today, Yesterday,
 * Previous 7 days, Previous 30 days and Older. Days are the reader's local days. Empty groups are left out.
 */
export function groupChats(
  chats: readonly ChatSummary[],
  now: number,
): ChatGroup[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const bounds = [
    { key: "today", label: "Today", from: today },
    { key: "yesterday", label: "Yesterday", from: today - DAY },
    { key: "week", label: "Previous 7 days", from: today - 7 * DAY },
    { key: "month", label: "Previous 30 days", from: today - 30 * DAY },
    { key: "older", label: "Older", from: Number.NEGATIVE_INFINITY },
  ];

  const pinned = chats
    .filter((c) => c.pinned)
    .sort(
      (a, b) =>
        (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || b.updatedAt - a.updatedAt,
    );
  const groups: ChatGroup[] = [];
  if (pinned.length > 0)
    groups.push({ key: "pinned", label: "Pinned", chats: pinned });

  const rest = chats
    .filter((c) => !c.pinned)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const bound of bounds) {
    const taken = rest.filter(
      (c) =>
        c.updatedAt >= bound.from && !groups.some((g) => g.chats.includes(c)),
    );
    if (taken.length > 0)
      groups.push({ key: bound.key, label: bound.label, chats: taken });
  }
  return groups;
}
