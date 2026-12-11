import type { ReactNode } from "react";

/**
 * Height-animating wrapper (from the reference harness). Uses the `grid-template-rows: 0fr -> 1fr` trick so content of unknown height can ease in and out with plain CSS
 * (see `.collapsible` in chat.css); closed, its content is hidden and not focusable.
 */
const Collapsible = ({
  open,
  id,
  children,
}: {
  open: boolean;
  id: string;
  children: ReactNode;
}) => (
  <div id={id} className={`collapsible${open ? " open" : ""}`}>
    <div className="collapsible-inner">{children}</div>
  </div>
);

export default Collapsible;
