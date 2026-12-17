// Saves, reads and resets the person's own system prompt (the editor behind the rail's "System prompt" button). SYSTEM-PROMPT.md is the DEFAULT and is never written here: the person's prompt
// goes to a file of its own in the data folder (see `customPromptPath`), and "Reset to default system prompt" is just deleting that file.
import fs from "node:fs";
import {
  checkPrompt,
  MAX_PROMPT_CHARS,
  type PromptState,
} from "@/lib/system-prompt";
import { writeTextAtomic } from "./json-store";
import { HOME_DIR } from "./subq";
import {
  customPromptPath,
  readSystemPrompt,
  resolveSystemPrompt,
  systemPromptPath,
} from "./system-prompt";

/** What was sent cannot be saved as the prompt (empty, too long, not text): the message is for the person. */
export class PromptRejected extends Error {}

export interface PromptStore {
  /** Where the person's own prompt is saved. */
  readonly file: string;
  /** The prompt in use now, and whether it is the person's own. Throws a `SystemPromptError` when no prompt can be used at all. */
  get(): PromptState;
  /** Saves the person's own prompt. Text that is the default's own text is the same as the default: nothing is kept apart then. Throws `PromptRejected`. */
  save(raw: unknown): PromptState;
  /** Goes back to the default: the person's file is deleted (nothing happens when there is none). */
  reset(): PromptState;
}

/** `defaultFile` is where SYSTEM-PROMPT.md is (found when asked, from the working folder; tests pass their own). */
export function createPromptStore(
  home: string,
  defaultFile: () => string = systemPromptPath,
): PromptStore {
  const file = customPromptPath(home);
  const get = (): PromptState => {
    const now = resolveSystemPrompt(defaultFile(), file);
    return {
      text: now.text,
      custom: now.custom,
      maxChars: MAX_PROMPT_CHARS,
      ...(now.problem ? { problem: now.problem } : {}),
    };
  };
  const reset = (): PromptState => {
    // Nothing is deleted unless the default can take over: with SYSTEM-PROMPT.md missing or empty, the person's own prompt is the only one there is (throws `SystemPromptError`).
    readSystemPrompt(defaultFile());
    fs.rmSync(file, { force: true });
    return get();
  };
  return {
    file,
    get,
    reset,
    save(raw) {
      const checked = checkPrompt(raw);
      if (!checked.ok) throw new PromptRejected(checked.error);
      // The default's own words are not "a prompt of my own": keeping them apart would freeze the person on today's default and ignore a later edit of SYSTEM-PROMPT.md.
      let isDefault = false;
      try {
        isDefault = readSystemPrompt(defaultFile()) === checked.text;
      } catch {
        // the default cannot be read: what the person wrote is kept, that is all they have
      }
      if (isDefault) return reset();
      writeTextAtomic(file, `${checked.text}\n`);
      return get();
    },
  };
}

export const promptStore = createPromptStore(HOME_DIR);
