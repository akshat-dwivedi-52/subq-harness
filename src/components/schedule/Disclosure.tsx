import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/**
 * A section that stays closed until it is wanted: its title and a one-line summary of what is in it are always visible, so nothing needs opening just to read the current
 * setting. Built on `<details>`, so the keyboard and screen readers already work. `open` forces it open (a field inside has an error to show).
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
}) => (
  <details className="disclosure" open={open || undefined}>
    <summary>
      <span className="d-title">{title}</span>
      {summary && <span className="d-summary">{summary}</span>}
      <ChevronRight className="d-chev" size={16} strokeWidth={1.75} />
    </summary>
    <div className="d-body">{children}</div>
  </details>
);

export default Disclosure;
