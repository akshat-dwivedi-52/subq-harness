"use client";

import Image from "next/image";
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

/** The first screen of a blank conversation. */
const EmptyState = () => {
  const { prefill } = useChat();
  return (
    <div className="empty">
      <Image
        className="logo"
        src="/subq-icon.svg"
        width={44}
        height={44}
        alt=""
        priority
      />
      <h1>What are we working on?</h1>
      <p>Ask anything, or attach a file. Long context is what SubQ is for.</p>
      <div className="suggestions">
        {SUGGESTIONS.map((s) => (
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
