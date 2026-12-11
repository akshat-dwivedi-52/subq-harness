// The record of what a research did (its helpers and every step they took), kept with the chat so it can be read after a reload or a restart. The live steps are shown as they happen; this
// is what is left of them: one small file per chat, `<home>/harness/research/<chat id>.json`, holding the steps of each research call by the call's id. It is removed with the chat.
import fs from "node:fs";
import path from "node:path";
import type { ResearchActivity } from "@/lib/protocol";
import { HOME_DIR } from "./subq";

/** The steps of one research, by the id of the `deep-research` tool call that made them. */
export type SavedResearch = Record<string, ResearchActivity[]>;

/** Most steps kept for one research: far more than a real one makes (about 100), so a runaway cannot fill the disk. */
export const MAX_STEPS = 400;

const KINDS = new Set(["search", "read", "helper", "tool"]);
const STATUSES = new Set(["running", "done", "error", "stopped"]);

/** Where a chat's research is kept. */
export const researchFile = (home: string, chatId: string): string =>
  path.join(home, "harness", "research", `${chatId}.json`);

// A step as it was saved, or nothing when the file holds something else (it can be edited, or half written by an old version).
function validStep(value: unknown): value is ResearchActivity {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.label === "string" &&
    typeof v.by === "string" &&
    typeof v.at === "number" &&
    typeof v.kind === "string" &&
    KINDS.has(v.kind) &&
    typeof v.status === "string" &&
    STATUSES.has(v.status)
  );
}

/** The research log of one data folder. */
export function createResearchLog(home: string) {
  /** All the research saved for a chat; empty when there is none or the file cannot be read. */
  function load(chatId: string): SavedResearch {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(researchFile(home, chatId), "utf8"));
    } catch {
      return {};
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: SavedResearch = {};
    for (const [callId, steps] of Object.entries(raw)) {
      if (!Array.isArray(steps)) continue;
      const good = steps.filter(validStep).slice(0, MAX_STEPS);
      if (good.length > 0) out[callId] = good;
    }
    return out;
  }

  /**
   * Saves the steps of one research (running ones are saved as stopped: nothing will finish them) next to the chat's earlier ones. A research that is saved again replaces its earlier
   * copy. Never throws: a full disk must not turn a good research into a failed one.
   */
  function save(
    chatId: string,
    callId: string,
    steps: readonly ResearchActivity[],
  ): void {
    try {
      const all = load(chatId);
      all[callId] = steps
        .slice(0, MAX_STEPS)
        .map((s) =>
          s.status === "running" ? { ...s, status: "stopped" as const } : s,
        );
      const file = researchFile(home, chatId);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(all)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      console.warn("[subq] could not save the research steps:", err);
    }
  }

  /** Forgets a chat's research (the chat was deleted). */
  function remove(chatId: string): void {
    fs.rmSync(researchFile(home, chatId), { force: true });
  }

  return { load, save, remove };
}

export type ResearchLog = ReturnType<typeof createResearchLog>;

/** The research log of the app's data folder. */
export const researchLog = createResearchLog(HOME_DIR);
