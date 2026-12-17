import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setConfigs } from "agent-accelerator";
import { getConversation, takeConversation } from "./registry";
import { resetSandboxStatus } from "./sandbox";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  resetSandboxStatus();
});

describe("a chat opened by the registry", () => {
  test("even with no project it can ask the person (code with no sandbox needs their yes), and is not refused out of hand", async () => {
    // a PATH with no bubblewrap on it: this computer has no sandbox as far as the server can tell
    process.env.PATH = "/nonexistent";
    resetSandboxStatus();
    const id = "test-registry-no-sandbox";
    const conversation = getConversation(id);
    const agent = (
      conversation as unknown as {
        agent: {
          tools: Record<
            string,
            { execute(i: unknown, c: unknown): Promise<unknown> }
          >;
        };
      }
    ).agent;
    const ctx = {
      toolCallId: "call-1",
      log() {},
      stop(reason: string): never {
        throw new Error(reason);
      },
    };
    const running = agent.tools.run_code?.execute(
      { code: "return 41 + 1;" },
      ctx,
    );
    // the question reaches the page's snapshot, in the call's row
    let asked = conversation.snapshot().approvals;
    for (let i = 0; i < 100 && asked.length === 0; i++) {
      await Bun.sleep(20);
      asked = conversation.snapshot().approvals;
    }
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      tool: "run_code",
      kind: "command",
      title: "Run code without a sandbox",
      callId: "call-1",
    });
    expect(asked[0]?.note).toContain("bubblewrap");
    expect(conversation.answerApproval(asked[0]?.id ?? "", "yes")).toBe(true);
    const result = String(await running);
    expect(result).toContain("(not sandboxed)");
    expect(result).toContain("42");
    conversation.close();
    takeConversation(id);
  }, 30_000);
});
