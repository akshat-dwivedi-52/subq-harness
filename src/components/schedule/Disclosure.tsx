"use client";

import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

/**
 * A section that stays closed until it is wanted: its title and a one-line summary of what is in it are always visible, so nothing needs opening just to read the current
 * setting. Built on `<details>`, so the keyboard and screen readers already work. `open` expands it automatically when a field inside has an error to show, while still letting the user close it.
 */
const Disclosure = ({
  title,
  summary,
  open,
  children,
}: {
  title: string;
  summary?: string;
  open?: boolean;
  children: ReactNode;
}) => {
  const [expanded, setExpanded] = useState(Boolean(open));
  useEffect(() => {
    if (open) setExpanded(true);
  }, [open]);

  return (
    <details
      className="disclosure"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <span className="d-title">{title}</span>
        {summary && <span className="d-summary">{summary}</span>}
        <ChevronRight className="d-chev" size={16} strokeWidth={1.75} />
      </summary>
      <div className="d-body">{children}</div>
    </details>
  );
};

export default Disclosure;
