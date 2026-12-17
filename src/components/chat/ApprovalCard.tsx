"use client";

import { CircleAlert } from "lucide-react";
import { useState } from "react";
import type { ApprovalInfo } from "@/lib/approvals";
import { approvalLabel, CODE_TOOL } from "@/lib/tools";
import "@/styles/approvals.css";
import { useChat } from "./ChatProvider";

/**
 * A tool is about to change something and asks first: what it will do, a preview (a diff for an edit, the command for a command), and Allow / Always allow / Deny. Shown inside the row of
 * the tool call it belongs to. "Always allow" is for an edit (this kind of change, in this chat), for a command that can be taught to the allow-list (that exact command, in this
 * project, from now on) and for code with no sandbox (every later program in this chat); a delete always asks (so it is not offered). Whatever is answered, the question disappears when the server says it is settled.
 */
const ApprovalCard = ({ approval }: { approval: ApprovalInfo }) => {
  const { answerApproval } = useChat();
  const [busy, setBusy] = useState(false);
  const decide = (decision: "yes" | "no" | "always") => {
    setBusy(true);
    void answerApproval(approval.id, decision).finally(() => setBusy(false));
  };
  // Code the person is asked to let run must be read whole (the box scrolls); a command is a line or two.
  const code = approval.tool === CODE_TOOL;
  const lines = (approval.detail ?? "").split("\n").slice(0, code ? 400 : 16);
  const label = approvalLabel(approval.tool);
  const command = approval.kind === "command" && !code;
  // "Always allow" remembers the words of the commands the built-in rules do not know: the label is `command(xargs wc), command(tree)`; an exact line (the older way) is not written like that.
  const words = approval.remember?.match(
    /^command\([^()]*\)(, command\([^()]*\))*$/,
  )
    ? [...approval.remember.matchAll(/command\(([^()]*)\)/g)].map(
        (m) => m[1] as string,
      )
    : null;
  return (
    <div className="approval" role="alert">
      <div className="approval-head">
        <CircleAlert size={18} aria-hidden="true" />
        <span className="approval-title">{approval.title}</span>
      </div>
      <div className="approval-who">
        {approval.by && approval.by !== "subq" ? `${approval.by} · ` : ""}
        Waiting for your approval
      </div>
      {approval.note && <div className="approval-note">{approval.note}</div>}
      {lines.length > 0 && lines[0] !== "" && (
        <pre className={`approval-detail${command ? " command" : ""}`}>
          {lines.map((line, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: a preview is a fixed list of lines, never reordered
              key={`${i}-${line.slice(0, 12)}`}
              className={
                line.startsWith("+ ")
                  ? "add"
                  : line.startsWith("- ")
                    ? "del"
                    : undefined
              }
            >
              {command ? `$ ${line}` : line}
              {"\n"}
            </span>
          ))}
        </pre>
      )}
      <div className="approval-actions">
        <button
          type="button"
          className="approve"
          disabled={busy}
          onClick={() => decide("yes")}
        >
          Allow
        </button>
        {approval.kind === "edit" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => decide("always")}
            title="Do not ask again for this kind of change in this chat"
          >
            Always allow “{label}”
          </button>
        )}
        {approval.kind === "command" && approval.remember && (
          <button
            type="button"
            disabled={busy}
            onClick={() => decide("always")}
            title={
              code
                ? "Later programs in this chat run without asking, until the chat is closed. Each one is still run with your own access."
                : words
                  ? `From now on any command that starts with ${words.join(", or ")} runs without asking, in every project. You can edit the list in Settings, Permissions.`
                  : `From now on this exact command runs without asking in this project: ${approval.remember}`
            }
          >
            {code
              ? "Always allow in this chat"
              : words
                ? `Always allow ${words.join(", ")}`
                : "Always allow this command"}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => decide("no")}>
          Deny
        </button>
      </div>
    </div>
  );
};

export default ApprovalCard;
