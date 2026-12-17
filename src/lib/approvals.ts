// Approvals: a tool that changes something on this computer asks the person first. Types shared by the server (which asks) and the page (which shows the question and takes the answer).

/** `manual`: every change asks. `accept-edits`: edits to files go ahead; anything that deletes, and anything else risky, still asks. */
export type ApprovalMode = "manual" | "accept-edits";
/**
 * `yes`: this once. `always`: for an edit, every later call of the same tool in this chat; for a command that offers it (`ApprovalInfo.remember`), the words of its commands from now on (a
 * permission, see server/permission-rules.ts), or the exact line in this project when part of it cannot be taught as words. `no`: not this.
 */
export type Decision = "yes" | "no" | "always";
/** `edit` changes a file; `delete` removes something (cannot be undone, so even auto-accept asks); `command` runs a program. */
export type ApprovalKind = "edit" | "delete" | "command";

/** One question waiting for the person, as the page shows it. */
export interface ApprovalInfo {
  id: string;
  /** The tool that asks (`write_file`, `edit_file`, `bash`). */
  tool: string;
  kind: ApprovalKind;
  /** The tool call it belongs to: the question is drawn inside that call's row. */
  callId?: string;
  /** Who asks, when it is not the Main Agent. */
  by?: string;
  /** What it wants to do: "Create notes.md (3 lines)". */
  title: string;
  /** A preview: a diff (lines starting with `+ ` and `- `), or a description. */
  detail?: string;
  /** Why it asks, when that is not obvious (a command that is not on the allow-list: "`npm` is not on the list of commands that run without asking"). */
  note?: string;
  /** Present when "Always allow" can teach the allow-list: what would be remembered, `command(xargs wc), command(tree)` (words), or the exact command line. */
  remember?: string;
  at: number;
}

export const isDecision = (v: unknown): v is Decision =>
  v === "yes" || v === "no" || v === "always";
export const isApprovalMode = (v: unknown): v is ApprovalMode =>
  v === "manual" || v === "accept-edits";
