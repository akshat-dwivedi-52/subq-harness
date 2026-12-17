"use client";

import {
  Bug,
  Code,
  Compass,
  FileText,
  FlaskConical,
  Lightbulb,
  ListChecks,
  type LucideIcon,
  PencilLine,
} from "lucide-react";
import FolderIcon from "../FolderIcon";
import AgentIcon from "./AgentIcon";
import { useChat } from "./ChatProvider";

interface Suggestion {
  icon: LucideIcon;
  title: string;
  hint: string;
  prompt: string;
}

// Starting points that work with plain chat today. They fill the prompt box (nothing is sent), so the person can change them first.
const SUGGESTIONS: readonly Suggestion[] = [
  {
    icon: Code,
    title: "Review my code",
    hint: "Find bugs and risky spots in a snippet or a file",
    prompt: "Review this code for bugs, edge cases and anything risky:\n\n",
  },
  {
    icon: FileText,
    title: "Digest a long document",
    hint: "Attach a file and ask for the key points",
    prompt:
      "Summarize the attached document: key points, decisions, open questions.",
  },
  {
    icon: ListChecks,
    title: "Plan a project",
    hint: "Turn a goal into milestones, risks and a first week",
    prompt:
      "Help me plan a project. My goal is: \n\nGive me milestones, the main risks, and what to do in the first week.",
  },
  {
    icon: Lightbulb,
    title: "Explain a concept",
    hint: "How sub-quadratic attention differs from dense attention",
    prompt:
      "Explain how sub-quadratic attention differs from standard dense attention, with a small worked example.",
  },
];

// Starting points inside a project: the agent can read and change its files, so these ask it to.
const PROJECT_SUGGESTIONS: readonly Suggestion[] = [
  {
    icon: Compass,
    title: "Explore this project",
    hint: "What it is and how it is organised",
    prompt:
      "Look through this project and explain what it is, how it is organised, and where to start reading.",
  },
  {
    icon: Bug,
    title: "Find problems",
    hint: "Bugs and risky spots in the code",
    prompt:
      "Review the code in this project for bugs, edge cases and anything risky. List what you find, most serious first.",
  },
  {
    icon: PencilLine,
    title: "Make a change",
    hint: "Describe it and the agent edits the files",
    prompt: "In this project, please: ",
  },
  {
    icon: FlaskConical,
    title: "Write tests",
    hint: "For the parts that have none",
    prompt:
      "Find the parts of this project that have no tests and write sensible ones for the most important.",
  },
];

/**
 * The first screen of a blank conversation. A small pill says which kind of chat this is (the same words as the sidebar's switch, and in a project the folder too), then the question, then
 * four starting points as cards. They fill the prompt box (nothing is sent), so the person can change them first.
 */
const EmptyState = () => {
  const { prefill, projects, projectId } = useChat();
  const project = projects.find((p) => p.id === projectId);
  const suggestions = project ? PROJECT_SUGGESTIONS : SUGGESTIONS;
  return (
    <div className="empty">
      <span
        className="empty-mode"
        title={
          project
            ? project.path
            : "Chats that are not tied to a folder: web, deep research and sub agents"
        }
      >
        {project ? <FolderIcon size={14} /> : <AgentIcon size={14} />}
        <span>{project ? "Agentic Project" : "Agentic Chat"}</span>
        {project && (
          <>
            <span className="empty-mode-dot" aria-hidden="true">
              ·
            </span>
            <strong>{project.name}</strong>
          </>
        )}
      </span>
      <h1>What are we working on?</h1>
      <p>
        {project
          ? "I can read and change the files in this folder. Changes ask first."
          : "Ask anything, or attach a file. Long context is what SubQ is for."}
      </p>
      <div className="suggestions">
        {suggestions.map((s) => (
          <button
            type="button"
            key={s.title}
            className="suggestion"
            onClick={() => prefill(s.prompt)}
          >
            <s.icon size={18} strokeWidth={1.6} aria-hidden="true" />
            <span className="suggestion-text">
              <strong>{s.title}</strong>
              <span>{s.hint}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

export default EmptyState;
