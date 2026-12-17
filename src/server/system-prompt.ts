// The Main Agent's system prompt lives in SYSTEM-PROMPT.md at the project root, and what that file says IS the prompt: the whole text, nothing added. There is no copy of it in the code, so
// there is nothing to keep in step. Edit the file and the next run of every chat (open ones too) uses the new text, with no restart.
//
// Because the whole file is sent to the model, it holds the prompt and nothing else: no title, no notes to yourself (they would be sent too). What the loader changes is only what an editor adds
// by itself: the byte-order mark, Windows line breaks (to \n) and the blank space at the very end of the file. Anything else, blank lines, indentation and Markdown included, goes through as written.
//
// SubQ decides whether to show its reasoning from the exact prompt text (see the note on prompts in subq.ts), so after ANY edit run `scripts/reasoning-rate.ts`.
//
// THE PERSON'S OWN PROMPT (the editor behind the rail's "System prompt" button) is saved in a file of its own, `<data folder>/harness/system-prompt.md`, and SYSTEM-PROMPT.md is never written by
// the app: it stays the default. While that file exists it IS the prompt; when it is gone (Reset to default system prompt deletes it) the default file is the prompt again. Both are read again on
// every call, so a save, a reset or an edit of the default counts on the next run of every chat, open ones too.
import fs from "node:fs";
import path from "node:path";
import { normalizePrompt } from "@/lib/system-prompt";

export const SYSTEM_PROMPT_FILE = "SYSTEM-PROMPT.md";

/** The name of the person's own prompt, inside `<data folder>/harness/`. */
export const CUSTOM_PROMPT_FILE = "system-prompt.md";

/** Where the person's own prompt is kept: in the data folder (git ignores it, `SUBQ_HOME` moves it), never next to SYSTEM-PROMPT.md. */
export const customPromptPath = (home: string): string =>
  path.join(home, "harness", CUSTOM_PROMPT_FILE);

/** The file is missing, unreadable or empty: the agent has no prompt to start with. */
export class SystemPromptError extends Error {}

/** Where the prompt is: next to package.json (the server runs from the project folder, as the data folder and the SDK's prompts also assume). */
export const systemPromptPath = (): string =>
  path.join(process.cwd(), SYSTEM_PROMPT_FILE);

/** The prompt as the file says it. Throws a `SystemPromptError` that says what to do when the file cannot be used. */
export function readSystemPrompt(file: string = systemPromptPath()): string {
  let raw: string;
  try {
    // read when asked, from wherever the file is: there is nothing for the bundler to trace (it would otherwise trace the whole project)
    raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
  } catch (err) {
    throw new SystemPromptError(
      `The system prompt file ${file} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). It holds the Main Agent's prompt and nothing else: restore it (git checkout ${SYSTEM_PROMPT_FILE}) or create it.`,
    );
  }
  const text = normalizePrompt(raw);
  if (text === "")
    throw new SystemPromptError(
      `The system prompt file ${file} is empty. The Main Agent's prompt is that file's whole text: write it there (or restore it with git checkout ${SYSTEM_PROMPT_FILE}).`,
    );
  return text;
}

/** The person's own prompt, or null when there is none (the file does not exist). Throws a `SystemPromptError` when the file is there but cannot be used. */
export function readCustomPrompt(file: string): string | null {
  let raw: string;
  try {
    raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw new SystemPromptError(
      `Your own system prompt ${file} cannot be read (${code ?? (err as Error).message}). The default prompt is used until it is fixed or reset.`,
    );
  }
  const text = normalizePrompt(raw);
  if (text === "")
    throw new SystemPromptError(
      `Your own system prompt ${file} is empty. The default prompt is used until it is fixed or reset.`,
    );
  return text;
}

/**
 * The prompt in use: the person's own if that file is there and good, else the default file's. A custom file that is there but bad (emptied by hand, unreadable) is not allowed to take the
 * chat down or to silently become an empty prompt: the default is used and `problem` says why. Throws only when the default itself cannot be used and there is no good custom prompt.
 */
export function resolveSystemPrompt(
  file: string = systemPromptPath(),
  customFile?: string,
): { text: string; custom: boolean; problem?: string } {
  let problem: string | undefined;
  if (customFile) {
    try {
      const own = readCustomPrompt(customFile);
      if (own !== null) return { text: own, custom: true };
    } catch (err) {
      problem = (err as Error).message;
    }
  }
  return {
    text: readSystemPrompt(file),
    custom: false,
    ...(problem ? { problem } : {}),
  };
}

export interface SystemPromptSource {
  file: string;
  /** The person's own prompt's file, when this source follows one. */
  customFile?: string;
  /**
   * The prompt now: the files are read again on every call, so an edit, a save or a reset counts at once. When what is used turns bad after a good read (deleted, emptied mid-edit) the last good
   * text is kept and the problem is logged once, so a half-saved file never breaks a chat that is already open.
   */
  current(): string;
}

/**
 * Starts following the prompt: the person's own (`customFile`, when given and present) or the default file. Throws a `SystemPromptError` right away if no prompt can be used now: an agent must
 * never start without its prompt.
 */
export function systemPromptSource(
  file: string = systemPromptPath(),
  customFile?: string,
): SystemPromptSource {
  let last = resolveSystemPrompt(file, customFile).text;
  let complained = "";
  const complain = (message: string, kept: string) => {
    if (message === complained) return;
    complained = message;
    console.error(`[subq] ${message}${kept ? ` ${kept}` : ""}`);
  };
  return {
    file,
    ...(customFile ? { customFile } : {}),
    current() {
      try {
        const now = resolveSystemPrompt(file, customFile);
        last = now.text;
        // a bad custom prompt of the person's: the default is in use, and that is said once
        if (now.problem) complain(now.problem, "");
        else complained = "";
      } catch (err) {
        complain(
          (err as Error).message,
          "Keeping the last prompt that was read until the file is fixed.",
        );
      }
      return last;
    },
  };
}
