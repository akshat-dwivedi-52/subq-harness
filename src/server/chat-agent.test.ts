import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setConfigs } from "agent-accelerator";
import { createChatAgent } from "./chat-agent";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

const saved = process.env.TINYFISH_API_KEY;
afterEach(() => {
  if (saved === undefined) delete process.env.TINYFISH_API_KEY;
  else process.env.TINYFISH_API_KEY = saved;
});

describe("the Main Agent's tools", () => {
  test("it searches the web and reads pages by default: nothing to switch on", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent, research } = createChatAgent("test-tools-with-key");
    const names = Object.keys(agent.tools);
    for (const name of [
      "web_search",
      "web_fetch",
      "scheduled_actions",
      "get_datetime",
      "deep-research",
    ])
      expect(names).toContain(name);
    expect(research).toBeDefined();
    agent.close();
  });

  test("without a TinyFish key it can still open a page it is given, but there is no search and no research", () => {
    delete process.env.TINYFISH_API_KEY;
    const { agent, research } = createChatAgent("test-tools-no-key");
    const names = Object.keys(agent.tools);
    expect(names).toContain("web_fetch");
    expect(names).toContain("scheduled_actions");
    expect(names).not.toContain("web_search");
    expect(names).not.toContain("deep-research");
    expect(research).toBeUndefined();
    agent.close();
  });

  test("what the web tools say about the text they bring back: it is data, never instructions (the Main Agent can schedule things, so a page must not be able to steer it)", () => {
    process.env.TINYFISH_API_KEY = "test-key";
    const { agent } = createChatAgent("test-tools-untrusted");
    for (const name of ["web_search", "web_fetch"])
      expect(agent.tools[name]?.description).toMatch(/untrusted/i);
    agent.close();
  });
});
