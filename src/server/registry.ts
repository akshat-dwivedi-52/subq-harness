// The live conversations of this server process. Kept on globalThis because Next can give every route handler (and every hot reload) its own copy of this module:
// they must all see the same conversations, or a message sent through one route would run in a different agent than the one the browser is watching.

import { isProjectId } from "@/lib/projects";
import type { ResearchActivity, ResearchLive } from "@/lib/protocol";
import { createApprovals } from "./approvals";
import { createChatAgent } from "./chat-agent";
import { chats } from "./chats";
import { Conversation } from "./conversation";
import { projects } from "./projects";

export { isConversationId } from "@/lib/chats";

interface Registry {
  conversations: Map<string, Conversation>;
  sweeper?: ReturnType<typeof setInterval>;
}
const holder = globalThis as typeof globalThis & { __subqRegistry?: Registry };
holder.__subqRegistry ??= { conversations: new Map() };
const registry: Registry = holder.__subqRegistry;

const IDLE_MS = 30 * 60_000;

// An idle conversation (nobody watching, nothing running) is closed after a while: that frees its memory and the lock on its session folder.
// Nothing is lost, the SDK saved the conversation at every step, and the next visit reopens it.
function sweep(): void {
  const now = Date.now();
  for (const [id, conversation] of registry.conversations) {
    if (conversation.busy || conversation.watchers > 0) continue;
    if (now - conversation.lastActive < IDLE_MS) continue;
    registry.conversations.delete(id);
    conversation.close();
  }
}

/** The conversation if this server has it open, without opening it. */
export function peekConversation(id: string): Conversation | undefined {
  return registry.conversations.get(id);
}

/** Takes an open conversation out of the registry (to delete it); the caller closes it. */
export function takeConversation(id: string): Conversation | undefined {
  const conversation = registry.conversations.get(id);
  registry.conversations.delete(id);
  return conversation;
}

/** The conversation with this id, opened (and resumed from its saved session) on first use. In: a valid id (check with isConversationId), out: the conversation. */
export function getConversation(
  id: string,
  /** The project the page says this chat is in. Only a chat that is not saved yet takes it: a saved chat keeps the project it was started in. */
  requestedProjectId?: string | null,
): Conversation {
  let conversation = registry.conversations.get(id);
  if (!conversation) {
    // The Research Agent's steps reach the conversation through this: it exists before the conversation does.
    const sink: {
      push: (activity: ResearchActivity) => void;
      live: (key: string, live: ResearchLive) => void;
      step: (activity: ResearchActivity) => void;
    } = { push: () => {}, live: () => {}, step: () => {} };
    const saved = chats.projectOf(id);
    const wanted =
      saved === undefined
        ? isProjectId(requestedProjectId)
          ? requestedProjectId
          : undefined
        : (saved ?? undefined);
    const project = wanted ? projects.get(wanted) : undefined;
    // Every chat can have a question to ask: a project chat's changes to files and commands, and code mode in any chat (a program that would run with no sandbox needs the person's yes).
    const approvals = createApprovals();
    const { agent, research, subagents } = createChatAgent(
      id,
      (activity) => sink.push(activity),
      (key, live) => sink.live(key, live),
      (activity) => sink.step(activity),
      project,
      approvals.gate,
    );
    conversation = new Conversation(
      id,
      agent,
      undefined,
      research,
      undefined,
      project?.id,
      approvals,
      subagents,
    );
    sink.push = (activity) => conversation?.researchActivity(activity);
    sink.live = (key, live) => conversation?.researchLive(key, live);
    sink.step = (activity) => conversation?.subAgentStep(activity);
    registry.conversations.set(id, conversation);
    registry.sweeper ??= setInterval(sweep, 5 * 60_000).unref();
  }
  return conversation;
}
