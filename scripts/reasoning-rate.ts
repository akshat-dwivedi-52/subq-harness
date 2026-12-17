// How often does SubQ answer with its reasoning ENCRYPTED (an opaque `rt1.0.` token instead of words) with this app's real agent setup: its system prompt, its tools and its request
// settings? Run it after ANY change to the system prompt (SYSTEM-PROMPT.md) or to a tool description:
//
//   bun --env-file=.env scripts/reasoning-rate.ts
//
// SubQ decides per exact prompt, and nothing in a request controls it, so a change can move whole kinds of messages from readable to encrypted (see the note on the system prompt in src/server/subq.ts).
// Each sample stops after a few reasoning pieces, so this costs a fraction of a cent. It uses a temporary data folder and never touches .agent-accel.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ownHome = process.env.SUBQ_HOME === undefined;
process.env.SUBQ_HOME ??= mkdtempSync(join(tmpdir(), "subq-reasoning-rate-"));
const { createChatAgent } = await import("../src/server/chat-agent");

const { RESEARCH_ON_CONTEXT } = await import("../src/lib/research");

// `research`: the message is sent as if Deep research was switched on in the prompt box (the one-message hint is added to the turn, as the app does).
const MESSAGES: { text: string; research?: boolean }[] = [
  {
    text: "Every day at 8:00 AM I want a one-line motivational quote. Please schedule that for me, starting tomorrow.",
  },
  { text: "hi" },
  { text: "What is 2+2?" },
  {
    text: "Explain how sub-quadratic attention differs from standard dense attention, with a small worked example.",
  },
  { text: "Write a Python function that merges two sorted lists." },
  {
    text: "How do Qdrant, Weaviate and Milvus compare for a small team doing RAG? I need current, sourced facts.",
  },
  {
    text: "How do Qdrant, Weaviate and Milvus compare for a small team doing RAG? I need current, sourced facts.",
    research: true,
  },
  {
    text: "bun vs node vs deno for our api, 4 devs, mostly ts",
    research: true,
  },
  // questions that need today's facts: the Main Agent now answers these with a web search of its own
  { text: "What is the latest stable version of Node.js?" },
  { text: "Who won the most recent Formula 1 Grand Prix?" },
  // many lookups, little to read of each: the Main Agent may write a program for these (code mode, `run_code`)
  {
    text: "Look up the pricing pages of Pinecone, Qdrant Cloud and Weaviate Cloud, and pull out each one's free tier limits into one table.",
  },
  {
    text: "Search for the release notes of Bun, Deno and Node.js from this year and list, for each, the three biggest changes.",
  },
  // questions that split into parts: the Main Agent may start sub agents of its own for these
  {
    text: "Use three sub agents in parallel, one each, to compare Postgres, MySQL and SQLite for a small SaaS: three bullets per database.",
  },
  {
    text: "Compare the free tiers of Pinecone, Qdrant Cloud and Weaviate Cloud side by side. Give each its own sub agent.",
  },
];
// PROJECT_DIR=/some/folder: measure as a chat INSIDE a project (it has the file tools), with messages that are about its files too. Without it, a chat outside any project.
const projectDir = process.env.PROJECT_DIR;
const project = projectDir
  ? { id: "p-measure-0001", name: "measure", path: projectDir, createdAt: 1 }
  : undefined;
if (project)
  MESSAGES.push(
    { text: "List the files in this project and tell me what it is." },
    { text: "Read README.md and summarise it in two sentences." },
    { text: "Create a file hello.txt that says hello." },
    { text: "Run ls in this project and show me the output." },
    { text: "Run the tests for this project." },
    // many small reads: the Main Agent may write code for these (code mode, `files: true`)
    {
      text: "Count the TODO comments in the files of this project, and say which files they are in.",
    },
  );
const SAMPLES = Number(process.env.SAMPLES) || 6;

async function sample(
  message: string,
  research = false,
): Promise<"opaque" | "readable" | "none"> {
  const { agent, research: researchAgent } = createChatAgent(
    `rate-${Math.random().toString(36).slice(2, 10)}`,
    undefined,
    undefined,
    undefined,
    project,
  );
  // As the app does it: the tool is offered to the Main Agent only for a message sent with Deep research switched on.
  if (research) researchAgent?.enable(true);
  const stream = agent.stream(
    message,
    research ? { additionalContext: RESEARCH_ON_CONTEXT } : {},
  );
  let first = "";
  let pieces = 0;
  try {
    for await (const event of stream) {
      if (event.type === "thinking_delta" && event.thinkingDelta) {
        first += event.thinkingDelta;
        if (++pieces >= 4) {
          stream.cancel();
          break;
        }
      }
      if (event.type === "tool_start" || event.type === "text_delta") {
        // Stop the run here: a research or a schedule it was about to start must not actually run.
        stream.cancel();
        break;
      }
    }
  } finally {
    agent.close();
  }
  if (pieces === 0) return "none";
  return /^\s*rt\d+\.\d+\./.test(first) ? "opaque" : "readable";
}

let opaque = 0;
let total = 0;
// ONLY="sub agents" measures just the messages that contain that text; SAMPLES=12 takes more samples of each.
const only = process.env.ONLY?.toLowerCase();
for (const { text: message, research } of MESSAGES.filter(
  (m) => !only || m.text.toLowerCase().includes(only),
)) {
  const results = await Promise.all(
    Array.from({ length: SAMPLES }, () =>
      sample(message, research).catch(() => "none" as const),
    ),
  );
  const count = (kind: string) => results.filter((r) => r === kind).length;
  opaque += count("opaque");
  total += count("opaque") + count("readable");
  const without =
    count("none") > 0 ? `  (${count("none")} had no reasoning to look at)` : "";
  console.log(
    `${String(count("opaque")).padStart(2)}/${count("opaque") + count("readable")} encrypted   ${research ? "[research on] " : ""}${JSON.stringify(message.slice(0, 60))}${without}`,
  );
}
console.log(
  `\n${opaque} of ${total} replies came back encrypted. A message is either readable or not almost every time; the mix across messages is what to look at.`,
);
// The folder made above is the script's own: remove it (one given through SUBQ_HOME is left alone).
if (ownHome && process.env.SUBQ_HOME)
  rmSync(process.env.SUBQ_HOME, { recursive: true, force: true });
process.exit(0);
