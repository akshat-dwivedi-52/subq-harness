// The approval policy, ported from the reference harness (Agent-Accelerator/harness/server/core/approvals.ts): the SDK only gives a tool `ctx.stop`; the rules (the modes, "always
// allow", one question at a time) live here. Changes from the reference: a question carries the id of the tool call it is about (so the page can draw it inside that call's row), it is
// declined when the run is aborted, and `delete` is a kind of its own that auto-accept does NOT wave through.
import type {
  ApprovalInfo,
  ApprovalKind,
  ApprovalMode,
  Decision,
} from "@/lib/approvals";

/** What a risky tool wants to do, shown to the person before anything happens. */
export interface ApprovalRequest {
  tool: string;
  kind: ApprovalKind;
  callId?: string;
  by?: string;
  title: string;
  detail?: string;
  /** Why it asks, shown with the question. */
  note?: string;
  /** What "Always allow" does for this request, when it does anything: `label` is shown, `save` runs when the person chooses it. Never sent to the page as code. */
  remember?: { label: string; save(): void };
}

export interface Gate {
  mode: ApprovalMode;
  /** True when the tool may go ahead (asks the person when the policy says so). False when they said no, or the run was stopped meanwhile. */
  check(req: ApprovalRequest, signal?: AbortSignal): Promise<boolean>;
}

/** A gate that allows nothing: what a tool gets when nobody can be asked (a script, a test). */
export const denyAll: Gate = { mode: "manual", check: async () => false };

export interface Approvals {
  gate: Gate;
  /** Who hears about questions (the conversation, which pushes them to the page). */
  listen(handlers: {
    onAsk(info: ApprovalInfo): void;
    onDone(id: string, decision: Decision): void;
  }): void;
  /** Settles a question; false when it is unknown (already answered). */
  answer(id: string, decision: Decision): boolean;
  /** Declines every open question (the run was stopped or the chat closed). */
  declineAll(): void;
  /** The questions waiting now, oldest first (a page that opens in the middle needs them). */
  pending(): ApprovalInfo[];
}

/**
 * One chat's approvals: the gate its tools call, and the way the person answers. Asks ONE question at a time (a model that asks for five changes at once is asked five times, in
 * order), remembers "always" per tool, and settles a question as "no" when the run is aborted.
 */
export function createApprovals(mode: ApprovalMode = "manual"): Approvals {
  const waiting = new Map<
    string,
    ApprovalInfo & { settle(d: Decision): void }
  >();
  const always = new Set<string>();
  let line: Promise<unknown> = Promise.resolve();
  let n = 0;
  let handlers: Parameters<Approvals["listen"]>[0] | undefined;

  const ask = (req: ApprovalRequest, signal?: AbortSignal): Promise<Decision> =>
    new Promise<Decision>((resolve) => {
      const id = `ap-${Date.now().toString(36)}-${++n}`;
      const settle = (decision: Decision): void => {
        if (!waiting.delete(id)) return;
        signal?.removeEventListener("abort", onAbort);
        handlers?.onDone(id, decision);
        resolve(decision);
      };
      const onAbort = (): void => settle("no");
      const { remember, ...shown } = req;
      const info: ApprovalInfo = {
        id,
        ...shown,
        ...(remember ? { remember: remember.label } : {}),
        at: Date.now(),
      };
      waiting.set(id, { ...info, settle });
      if (signal?.aborted) return settle("no");
      signal?.addEventListener("abort", onAbort, { once: true });
      handlers?.onAsk(info);
    });

  const gate: Gate = {
    mode,
    check(req, signal) {
      if (signal?.aborted) return Promise.resolve(false);
      if (gate.mode === "accept-edits" && req.kind === "edit")
        return Promise.resolve(true);
      const turn = line.then(async () => {
        if (signal?.aborted) return false;
        // "always" for an edit is per tool for this chat; for a command it teaches the allow-list that exact command (only when the request offered it); a delete never has one
        if (always.has(req.tool) && req.kind === "edit") return true;
        const decision = await ask(req, signal);
        if (decision === "always") {
          if (req.kind === "edit") always.add(req.tool);
          else if (req.kind === "command" && req.remember) req.remember.save();
        }
        return decision !== "no";
      });
      line = turn.catch(() => undefined);
      return turn;
    },
  };

  return {
    gate,
    listen: (h) => {
      handlers = h;
    },
    answer(id, decision) {
      const p = waiting.get(id);
      if (!p) return false;
      p.settle(decision);
      return true;
    },
    declineAll() {
      for (const p of [...waiting.values()]) p.settle("no");
    },
    pending: () =>
      [...waiting.values()].map(({ settle: _settle, ...info }) => info),
  };
}
