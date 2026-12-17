// What the system prompt may be, shared by the server (which saves it) and the editor in the browser (which counts it), so both agree on what is too long and what is empty.

/** The longest custom prompt, in characters. The prompt is sent with every request, so a huge one is a mistake (the default is about a thousand). */
export const MAX_PROMPT_CHARS = 20_000;

// Written as a code point: as an escape or a literal character it is invisible in an editor, and tools rewrite it.
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

/**
 * The text a file or a text box holds, as the prompt: only what an editor adds by itself is dropped (the byte-order mark, Windows line breaks, written as \n, and the blank space at the very
 * end). Blank lines, indentation and Markdown go through as written, and so does blank space at the start (the author's).
 */
export function normalizePrompt(raw: string): string {
  return (raw.startsWith(BYTE_ORDER_MARK) ? raw.slice(1) : raw)
    .replace(/\r\n?/g, "\n")
    .replace(/\s+$/, "");
}

export type PromptCheck =
  | { ok: true; text: string }
  | { ok: false; error: string };

/** Whether this can be saved as the system prompt, and the text that would be saved. In: whatever the browser sent. */
export function checkPrompt(raw: unknown): PromptCheck {
  if (typeof raw !== "string")
    return { ok: false, error: "The prompt must be text." };
  const text = normalizePrompt(raw);
  if (text.trim() === "")
    return {
      ok: false,
      error:
        "The prompt cannot be empty. To go back to the default, use Reset to default system prompt.",
    };
  if (text.length > MAX_PROMPT_CHARS)
    return {
      ok: false,
      error: `The prompt is ${text.length.toLocaleString("en-US")} characters; the most it can be is ${MAX_PROMPT_CHARS.toLocaleString("en-US")}.`,
    };
  return { ok: true, text };
}

/** What the editor shows and the routes answer. */
export interface PromptState {
  /** The prompt in use now. */
  text: string;
  /** True when it is the person's own prompt (saved apart from SYSTEM-PROMPT.md); false when it is the default file's. */
  custom: boolean;
  /** The most characters a prompt may have. */
  maxChars: number;
  /** Set when a saved custom prompt could not be used (so the default is in use): what is wrong with it. */
  problem?: string;
}
