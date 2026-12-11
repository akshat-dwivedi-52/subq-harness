// The SDK's own prompts (the scheduling tool's manual, the messages the model gets back when it calls a tool wrongly, and so on), read from the SDK's files on disk.
//
// Why this exists: the SDK loads each prompt with `readFileSync(new URL(`./${file}`, import.meta.url))`. Under bun or node that is right. Inside Next's server bundle it is not:
// the bundler cannot follow the computed file name, and EVERY prompt but one came back as the same 32-character stub, "[Additional Context]\n{{context}}". So in the real app the
// Main Agent saw no manual for `scheduled_actions` at all, only the field descriptions (where `startCookingInAdvance` is marked optional), and got that stub as the explanation
// whenever it called a tool wrongly. That is why it failed its first `create` in 10 of 12 runs. Passing these as `AgentConfig.prompts` makes every agent use the right text.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentConfig } from "agent-accelerator";

/** The SDK's prompts by name, and the file of each (the SDK's own table is private). A test checks this against the SDK, so a rename or a new prompt shows up there. */
export const PROMPT_FILES = {
  reasoningDirective: "reasoning-directive.md",
  structuredOutput: "structured-output.md",
  additionalContext: "additional-context.md",
  toolBridge: "tool-bridge.md",
  toolTruncatedArguments: "tool-truncated-arguments.md",
  toolNotFound: "tool-not-found.md",
  toolSchemaError: "tool-schema-error.md",
  toolRepeatBlocked: "tool-repeat-blocked.md",
  toolInterrupted: "tool-interrupted.md",
  workerReplied: "worker-replied.md",
  workerFailed: "worker-failed.md",
  subagentsTool: "subagents-tool.md",
  scheduledActionsTool: "scheduled-actions-tool.md",
} as const;

type Prompts = NonNullable<AgentConfig["prompts"]>;

/** Where the SDK's prompt files are (the app runs from its own folder, as the data folder assumes). */
const defaultDir = (): string =>
  join(process.cwd(), "node_modules", "agent-accelerator", "src", "prompts");

let cached: Prompts | undefined;

/**
 * Every SDK prompt, read from `dir` (the SDK's own folder by default). A file that cannot be read is left out, so that prompt keeps the SDK's own default, and the problem is
 * logged once. Pass the result as `prompts` when creating an Agent.
 */
export function sdkPrompts(dir?: string): Prompts {
  if (dir === undefined && cached) return cached;
  const where = dir ?? defaultDir();
  const prompts: Record<string, string> = {};
  const missing: string[] = [];
  for (const [name, file] of Object.entries(PROMPT_FILES)) {
    try {
      // Same as the SDK: without the final newline.
      prompts[name] = readFileSync(join(where, file), "utf8").replace(
        /\n$/,
        "",
      );
    } catch {
      missing.push(file);
    }
  }
  if (missing.length > 0)
    console.error(
      `[subq] could not read the SDK's prompt files (${missing.join(", ")}) in ${where}: the model gets the SDK's built-in text for those, which is wrong inside a Next server bundle.`,
    );
  if (dir === undefined) cached = prompts as Prompts;
  return prompts as Prompts;
}
