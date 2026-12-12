// The Main Agent of one chat, built the one way the app builds it: the scheduling tools, the web tools (searching the web and reading a page: always on, nothing to switch), and, when a
// TinyFish key is set, the Research Agent as a tool. The chat registry uses this, and so do the measuring scripts (scripts/*.ts), so what they measure is what the app sends, not a lookalike.
import type { Agent } from "agent-accelerator";
import type { ResearchActivity, ResearchLive } from "@/lib/protocol";
import { createResearch, type Research } from "./research";
import { scheduleTools } from "./schedule";
import { createAgent } from "./subq";
import { tinyfishKey, webTools } from "./web";

/** The chat's agent, and its research handle (undefined without a TinyFish key). `onActivity` receives the Research Agent's steps, `onLive` what its helpers are saying as they say it. */
export function createChatAgent(
  id: string,
  onActivity: (activity: ResearchActivity) => void = () => {},
  onLive?: (key: string, live: ResearchLive) => void,
): { agent: Agent; research: Research | undefined } {
  const research = createResearch({ onActivity, onLive });
  // Web search needs the TinyFish key (without one the Main Agent can still open a page it is given); the Research Agent has its own copy of the tools, with its own pacing.
  const tools = {
    ...scheduleTools(),
    ...webTools({ tinyfishKey: tinyfishKey() }),
  };
  return {
    agent: createAgent(id, tools, research ? [research.spec] : []),
    research,
  };
}
