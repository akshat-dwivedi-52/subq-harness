// The Main Agent of one chat, built the one way the app builds it: the scheduling tools, the web tools (searching the web and reading a page: always on, nothing to switch), its own
// helpers (sub-agents it starts itself, helpers.ts) and, when a TinyFish key is set, the Research Agent as a tool. The chat registry uses this, and so do the measuring scripts (scripts/*.ts), so what they measure is what the app sends, not a lookalike.
import type { Agent, ToolDefinition } from "agent-accelerator";
import type { Project } from "@/lib/projects";
import type { ResearchActivity, ResearchLive } from "@/lib/protocol";
import {
  createSubAgentTracker,
  SUBAGENTS_TOOL,
  type SubAgentTracker,
} from "@/lib/subagents";
import { allowlist } from "./allowlist";
import { denyAll, type Gate } from "./approvals";
import { createFileTools } from "./files";
import { helperSetup } from "./helpers";
import { createResearch, hearWorker, type Research } from "./research";
import { scheduleTools } from "./schedule";
import { createShellTool } from "./shell";
import { createAgent } from "./subq";
import { tinyfishKey, webTools } from "./web";

/** A sub agent works in the background after the run that started it has ended: what it says as it goes is taken from its call (the id of the `subagents` call is the key), not from that run's stream. */
export function hearSubAgents(
  agent: Agent,
  onLive: (key: string, live: ResearchLive) => void,
): void {
  const subagentsTool = agent.tools[SUBAGENTS_TOOL];
  if (subagentsTool)
    agent.tools[SUBAGENTS_TOOL] = {
      ...subagentsTool,
      execute: (input, ctx) =>
        subagentsTool.execute(input, hearWorker(ctx, onLive)),
    };
}

/** The chat's agent, and its research handle (undefined without a TinyFish key). `onActivity` receives the Research Agent's steps, `onLive` what its helpers are saying as they say it, `onSubAgentStep` what the Main Agent's own sub agents do. */
export function createChatAgent(
  id: string,
  onActivity: (activity: ResearchActivity) => void = () => {},
  onLive?: (key: string, live: ResearchLive) => void,
  /** What the Main Agent's own sub agents do, step by step (see helpers.ts). */
  onSubAgentStep: (activity: ResearchActivity) => void = () => {},
  /** The project this chat belongs to: the Main Agent gets file tools for that folder (and only a chat in a project does), its sub agents the ones that only look. */
  project?: Project,
  /** What the file tools ask before they change anything (see approvals.ts). Without one they are given a gate that refuses everything: nothing can be changed. */
  gate: Gate = denyAll,
): {
  agent: Agent;
  research: Research | undefined;
  subagents: SubAgentTracker;
} {
  const research = createResearch({ onActivity, onLive });
  // Web search needs the TinyFish key (without one the Main Agent can still open a page it is given); the Research Agent has its own copy of the tools, with its own pacing.
  const web = webTools({ tinyfishKey: tinyfishKey() });
  let files: Record<string, ToolDefinition> = {};
  let look: Record<string, ToolDefinition> = {};
  if (project) {
    try {
      files = {
        ...createFileTools(project.path, { name: project.name, gate }),
        ...createShellTool(
          project.path,
          gate,
          project.name,
          allowlist.forProject(project.id),
        ),
      };
      look = createFileTools(project.path, {
        name: project.name,
        readOnly: true,
      });
    } catch (err) {
      // the folder is gone (moved or deleted): the chat still opens, without file access
      console.error(
        `[subq] project folder ${project.path} is not usable:`,
        err,
      );
    }
  }
  // The sub agents of the Main Agent report to this tracker; the chat settles them through it (see Conversation).
  const subagents = createSubAgentTracker(onSubAgentStep);
  const tools = {
    ...scheduleTools(),
    ...web,
    ...files,
    // The research tool is not here: the Main Agent is told of it only while Deep research is switched on (`research.enable`, see Conversation.send).
  };
  const agent = createAgent(
    id,
    tools,
    // The Main Agent's helpers get the same web tool objects (one search pace for the chat), never the scheduling tools.
    helperSetup(web, subagents, look),
  );
  research?.attach(agent);
  if (onLive) hearSubAgents(agent, onLive);
  return { agent, research, subagents };
}
