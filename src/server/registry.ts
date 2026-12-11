// The live conversations of this server process. Kept on globalThis because Next can give every route handler (and every hot reload) its own copy of this module:
// they must all see the same conversations, or a message sent through one route would run in a different agent than the one the browser is watching.

import type { ResearchActivity, ResearchLive } from "@/lib/protocol";
import { createChatAgent } from "./chat-agent";
import { Conversation } from "./conversation";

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
export function getConversation(id: string): Conversation {
  let conversation = registry.conversations.get(id);
  if (!conversation) {
    // The Research Agent's steps reach the conversation through this: it exists before the conversation does.
    const sink: {
      push: (activity: ResearchActivity) => void;
      live: (key: string, live: ResearchLive) => void;
    } = { push: () => {}, live: () => {} };
    const { agent, research } = createChatAgent(
      id,
      (activity) => sink.push(activity),
      (key, live) => sink.live(key, live),
    );
    conversation = new Conversation(id, agent, undefined, research);
    sink.push = (activity) => conversation?.researchActivity(activity);
    sink.live = (key, live) => conversation?.researchLive(key, live);
    registry.conversations.set(id, conversation);
    registry.sweeper ??= setInterval(sweep, 5 * 60_000).unref();
  }
  return conversation;
}
