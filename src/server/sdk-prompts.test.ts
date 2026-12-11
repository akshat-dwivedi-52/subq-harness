import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_PROMPTS } from "agent-accelerator";
import { PROMPT_FILES, sdkPrompts } from "./sdk-prompts";

describe("sdkPrompts", () => {
  test("covers exactly the prompts the SDK has, and reads the same text the SDK intends", () => {
    // Under bun the SDK loads its own files correctly, so it is the reference: a renamed or new prompt, or a wrong file name here, fails this.
    expect(Object.keys(PROMPT_FILES).sort()).toEqual(
      Object.keys(DEFAULT_PROMPTS).sort(),
    );
    expect(sdkPrompts()).toEqual({ ...DEFAULT_PROMPTS });
  });

  test("the scheduling manual is the real one: commands, timing advice and the field the model kept leaving out", () => {
    const manual = sdkPrompts().scheduledActionsTool ?? "";
    expect(manual).toContain("COMMANDS");
    expect(manual).toContain("TIMING ADVICE");
    expect(manual).toContain("startCookingInAdvance");
    expect(manual).toContain("{{TOOLS}}");
    expect(manual).not.toContain("[Additional Context]");
  });

  test("no prompt is the stub the bundler produced", () => {
    for (const [name, text] of Object.entries(sdkPrompts()))
      if (name !== "additionalContext")
        expect(text).not.toBe("[Additional Context]\n{{context}}");
  });

  test("a file that cannot be read is left out (the SDK's own text stays) instead of failing", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "subq-prompts-"));
    try {
      fs.writeFileSync(path.join(empty, PROMPT_FILES.toolNotFound), "custom\n");
      const prompts = sdkPrompts(empty);
      expect(prompts.toolNotFound).toBe("custom");
      expect(Object.keys(prompts)).toEqual(["toolNotFound"]);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
