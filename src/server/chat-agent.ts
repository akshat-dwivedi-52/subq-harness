// The Main Agent of one chat, built the one way the app builds it: the scheduling tools, code mode (`run_code`, code-mode.ts), the web tools (searching the web and reading a page: always on, nothing to switch), its own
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
import { createCodeMode, TOOL_RETURNS } from "./code-mode";
import { createFileTools } from "./files";
import { helperSetup } from "./helpers";
import { permissions } from "./permissions";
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
          permissions,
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
  const schedule = scheduleTools();
  // Code mode: the model writes code that calls tools, in a REPL that keeps its variables. The code gets the READ-ONLY tools (the web, the clock, read_file in a project), never scheduling and
  // never anything that changes a file or runs a command: those ask the person one call at a time, and a program making thirty of them would defeat that (see code-mode.ts). The web tools
  // are given only to the default session, with read_file (the session that reads the computer's files reads them directly, under the hidden-places rules: `defaultOnly`); the clock goes to both.
  const code = createCodeMode({
    gate,
    returns: TOOL_RETURNS,
    ...(project && look.read_file ? { projectRoot: project.path } : {}),
    tools: {
      ...(schedule.get_datetime ? { get_datetime: schedule.get_datetime } : {}),
    },
    defaultOnly: {
      ...(look.read_file ? { read_file: look.read_file } : {}),
      ...(web.web_search ? { web_search: web.web_search } : {}),
      ...(web.web_fetch ? { web_fetch: web.web_fetch } : {}),
    },
  });
  const tools = {
    ...schedule,
    ...web,
    ...files,
    ...code.tools,
    // The research tool is not here: the Main Agent is told of it only while Deep research is switched on (`research.enable`, see Conversation.send).
  };
  const agent = createAgent(
    id,
    tools,
    // The Main Agent's helpers get the same web tool objects (one search pace for the chat), never the scheduling tools.
    helperSetup(web, subagents, look),
  );
  // The REPL sessions are processes: they end with the chat (the SDK closes an agent when the chat is deleted or idle for 30 minutes).
  const closeAgent = agent.close.bind(agent);
  agent.close = (...args: Parameters<typeof agent.close>) => {
    code.close();
    return closeAgent(...args);
  };
  research?.attach(agent);
  if (onLive) hearSubAgents(agent, onLive);
  return { agent, research, subagents };
}
