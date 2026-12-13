"use client";

import "katex/dist/katex.min.css";
import { Check, Copy } from "lucide-react";
import {
  type ComponentProps,
  type ComponentPropsWithoutRef,
  isValidElement,
  memo,
  type ReactNode,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { prepareMarkdown } from "@/lib/math";

/** A small "Copy" button that says "Copied" for a moment. */
export function CopyButton({
  text,
  label = "Copy",
}: {
  text: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return; // clipboard blocked: nothing to confirm
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      className="tool-button"
      onClick={copy}
      aria-label={label}
    >
      {copied ? (
        <Check size={14} strokeWidth={2} />
      ) : (
        <Copy size={14} strokeWidth={1.75} />
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

// The plain text inside a rendered node (a code block's children are an element holding the text).
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return textOf(node.props.children);
  return "";
}

// A fenced code block: a header with the language and a copy button, then the code.
function Pre({ children }: ComponentPropsWithoutRef<"pre">) {
  const code = isValidElement<{ className?: string }>(children)
    ? children
    : null;
  const language = /language-([\w+#.-]+)/.exec(
    code?.props.className ?? "",
  )?.[1];
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{language ?? "text"}</span>
        <CopyButton
          text={textOf(children).replace(/\n$/, "")}
          label="Copy code"
        />
      </div>
      <pre>{children}</pre>
    </div>
  );
}

const components: Components = {
  pre: Pre,
  // Links open in a new tab and never hand the new page a way back to this one.
  a: ({ node: _node, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer" />
  ),
  // A wide table scrolls inside its own box instead of pushing the page sideways.
  table: ({ node: _node, ...props }) => (
    <div className="table-wrap">
      <table {...props} />
    </div>
  ),
};

// Tables and task lists (gfm), then math: remark-math finds `$...$` and `$$...$$`, rehype-katex draws it. react-markdown alone has no math stage at all.
const remarkPlugins = [remarkGfm, remarkMath];
// A formula KaTeX cannot read is shown as its source in the error color (never a crash); `strict: "ignore"` accepts the LaTeX habits models have.
const rehypePlugins: NonNullable<
  ComponentProps<typeof ReactMarkdown>["rehypePlugins"]
> = [
  [
    rehypeKatex,
    { throwOnError: false, strict: "ignore", errorColor: "var(--c-error)" },
  ],
];

/** The model's answer as formatted text. Raw HTML in it is never rendered (react-markdown escapes it). `streaming` adds the blinking dot at the end of the text. */
const Markdown = memo(function Markdown({
  text,
  streaming,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className={`md${streaming ? " streaming" : ""}`}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {prepareMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
});

export default Markdown;
