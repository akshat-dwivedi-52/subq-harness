"use client";

import Image from "next/image";
import Link from "next/link";
import { isPlainClick, useStartChat } from "./chat/useStartChat";

/** The logo and name. It is a link to the blank main page: the same as New chat, from anywhere (a click with a modifier key still opens the page in a new tab, as for any link). */
const Brand = ({
  onNavigate,
  priority,
}: {
  /** Runs after the click took the person to a new chat (the sidebar uses it to close itself when it is an overlay). */
  onNavigate?: () => void;
  priority?: boolean;
}) => {
  const { startChat } = useStartChat();
  return (
    <Link
      href="/"
      className="brand"
      title="New chat"
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        startChat();
        onNavigate?.();
      }}
    >
      <Image
        className="logo"
        src="/subq-icon.svg"
        width={18}
        height={18}
        alt=""
        priority={priority}
      />
      <span>SubQ Harness</span>
    </Link>
  );
};

export default Brand;
