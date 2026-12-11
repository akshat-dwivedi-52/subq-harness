"use client";

import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

/**
 * A modal dialog on the browser's own `<dialog>`: focus is kept inside, Escape closes it, and what is behind it cannot be reached. A click on the dim area closes it too.
 * It is mounted only while open, so it opens as soon as it appears.
 */
const Dialog = ({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? " wide" : ""}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // The dialog element itself is the dim area around its box: only a click that lands on it (not on its content) closes it.
        if (event.target === ref.current) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="dialog-box">
        <header className="dialog-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="side-icon-button"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
};

export default Dialog;
