"use client";

import { Folder } from "lucide-react";
import { useChat } from "./ChatProvider";

// Starting points that work with plain chat today. They fill the prompt box (nothing is sent), so the person can change them first.
const SUGGESTIONS = [
  {
    title: "Explain a concept",
    hint: "How sub-quadratic attention differs from dense attention",
    prompt:
      "Explain how sub-quadratic attention differs from standard dense attention, with a small worked example.",
  },
  {
    title: "Review my code",
    hint: "Find bugs and risky spots in a snippet or a file",
    prompt: "Review this code for bugs, edge cases and anything risky:\n\n",
  },
  {
    title: "Plan a project",
    hint: "Turn a goal into milestones, risks and a first week",
    prompt:
      "Help me plan a project. My goal is: \n\nGive me milestones, the main risks, and what to do in the first week.",
  },
  {
    title: "Digest a long document",
    hint: "Attach a file and ask for the key points",
    prompt:
      "Summarize the attached document: key points, decisions, open questions.",
  },
] as const;

// Starting points inside a project: the agent can read and change its files, so these ask it to.
const PROJECT_SUGGESTIONS = [
  {
    title: "Explore this project",
    hint: "What it is and how it is organised",
    prompt:
      "Look through this project and explain what it is, how it is organised, and where to start reading.",
  },
  {
    title: "Find problems",
    hint: "Bugs and risky spots in the code",
    prompt:
      "Review the code in this project for bugs, edge cases and anything risky. List what you find, most serious first.",
  },
  {
    title: "Make a change",
    hint: "Describe it and the agent edits the files",
    prompt: "In this project, please: ",
  },
  {
    title: "Write tests",
    hint: "For the parts that have none",
    prompt:
      "Find the parts of this project that have no tests and write sensible ones for the most important.",
  },
] as const;

/** The first screen of a blank conversation. */
const EmptyState = () => {
  const { prefill, projects, projectId } = useChat();
  const project = projects.find((p) => p.id === projectId);
  const suggestions = project ? PROJECT_SUGGESTIONS : SUGGESTIONS;
  return (
    <div className="empty">
      <span className="empty-brand">SubQ Harness</span>
      <h1>What are we working on?</h1>
      <p>
        {project
          ? "I can read and change the files in this project's folder."
          : "Ask anything, or attach a file. Long context is what SubQ is for."}
      </p>
      {project && (
        <span className="empty-project" title={project.path}>
          <Folder size={13} aria-hidden="true" />
          <span>{project.name}</span>
        </span>
      )}
      <div className="suggestions">
        {suggestions.map((s) => (
          <button
            type="button"
            key={s.title}
            className="suggestion"
            onClick={() => prefill(s.prompt)}
          >
            <strong>{s.title}</strong>
            <span>{s.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
};

export default EmptyState;
