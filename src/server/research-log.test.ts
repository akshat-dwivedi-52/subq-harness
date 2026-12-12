import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ResearchActivity } from "@/lib/protocol";
import { createResearchLog, MAX_STEPS, researchFile } from "./research-log";

const homes: string[] = [];
function temp() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "subq-research-log-"));
  homes.push(home);
  return home;
}
afterEach(() => {
  for (const home of homes.splice(0))
    fs.rmSync(home, { recursive: true, force: true });
});

const step = (
  id: string,
  over: Partial<ResearchActivity> = {},
): ResearchActivity => ({
  id,
  kind: "search",
  by: "Sub Agent 1",
  label: id,
  status: "done",
  at: 1,
  ...over,
});
const CHAT = "c-11111111-2222-4333-8444-555555555555";

describe("the research log", () => {
  test("what was saved comes back exactly, with its results, by the id of the research call", () => {
    const log = createResearchLog(temp());
    const steps = [
      step("p1", {
        kind: "helper",
        by: "lead",
        worker: "Sub Agent 1",
        text: "- a finding (https://e.test)",
      }),
      step("s1", {
        sources: [{ title: "T", url: "https://e.test", snippet: "S" }],
        detail: "1 result",
        ms: 900,
      }),
      step("r1", {
        kind: "read",
        text: "the start of a page",
        detail: "A page",
      }),
    ];
    log.save(CHAT, "call-1", steps);
    expect(log.load(CHAT)).toEqual({ "call-1": steps });
  });

  test("a chat that has no research, or a file that is not there, reads as empty", () => {
    const log = createResearchLog(temp());
    expect(log.load(CHAT)).toEqual({});
  });

  test("two researches in one chat are kept apart, and saving one again replaces only its own copy", () => {
    const log = createResearchLog(temp());
    log.save(CHAT, "call-1", [step("a")]);
    log.save(CHAT, "call-2", [step("b")]);
    log.save(CHAT, "call-1", [step("a"), step("a2")]);
    const all = log.load(CHAT);
    expect(Object.keys(all).sort()).toEqual(["call-1", "call-2"]);
    expect(all["call-1"]?.map((s) => s.id)).toEqual(["a", "a2"]);
    expect(all["call-2"]?.map((s) => s.id)).toEqual(["b"]);
  });

  test("a step that was still going when it was saved is saved as stopped: nothing will ever finish it", () => {
    const log = createResearchLog(temp());
    log.save(CHAT, "call-1", [step("a", { status: "running" }), step("b")]);
    expect(log.load(CHAT)["call-1"]?.map((s) => s.status)).toEqual([
      "stopped",
      "done",
    ]);
  });

  test("a runaway cannot fill the disk: only the first steps are kept", () => {
    const log = createResearchLog(temp());
    log.save(
      CHAT,
      "call-1",
      Array.from({ length: MAX_STEPS + 50 }, (_, i) => step(`s${i}`)),
    );
    expect(log.load(CHAT)["call-1"]).toHaveLength(MAX_STEPS);
  });

  test("a file that was edited or damaged gives back what is still good and never throws", () => {
    const home = temp();
    const log = createResearchLog(home);
    const file = researchFile(home, CHAT);
    fs.mkdirSync(path.dirname(file), { recursive: true });

    fs.writeFileSync(file, "{ not json");
    expect(log.load(CHAT)).toEqual({});
    fs.writeFileSync(file, JSON.stringify([1, 2]));
    expect(log.load(CHAT)).toEqual({});
    fs.writeFileSync(
      file,
      JSON.stringify({
        good: [step("a")],
        notAList: "x",
        mixed: [
          step("b"),
          { id: "no-kind" },
          { ...step("c"), kind: "bogus" },
          { ...step("d"), status: "weird" },
          null,
          7,
        ],
        empty: [],
      }),
    );
    const loaded = log.load(CHAT);
    expect(Object.keys(loaded).sort()).toEqual(["good", "mixed"]);
    expect(loaded.mixed?.map((s) => s.id)).toEqual(["b"]);
  });

  test("saving never throws, even when the folder cannot be written", () => {
    const home = temp();
    // a FILE where the folder should be: every write fails
    fs.mkdirSync(path.join(home, "harness"), { recursive: true });
    fs.writeFileSync(path.join(home, "harness", "research"), "in the way");
    const log = createResearchLog(home);
    expect(() => log.save(CHAT, "call-1", [step("a")])).not.toThrow();
  });

  test("remove forgets the chat's research and is fine when there is none", () => {
    const home = temp();
    const log = createResearchLog(home);
    log.save(CHAT, "call-1", [step("a")]);
    expect(fs.existsSync(researchFile(home, CHAT))).toBe(true);
    log.remove(CHAT);
    expect(fs.existsSync(researchFile(home, CHAT))).toBe(false);
    expect(() => log.remove(CHAT)).not.toThrow();
  });

  test("the methods work on their own, without the object (they are passed around)", () => {
    const { save, load } = createResearchLog(temp());
    save(CHAT, "call-1", [step("a")]);
    expect(load(CHAT)["call-1"]).toHaveLength(1);
  });
});
