"use client";

import { usePathname, useRouter } from "next/navigation";
import type { MouseEvent } from "react";
import { useChat } from "./ChatProvider";

/** A plain left click: the page handles it. A click with a modifier key (open in a new tab) is left to the browser, as for any link. */
export const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/**
 * Takes the person to a new, blank chat. On the chat it starts one (and does nothing while the chat is already empty); on any other page it goes back to the chat first. The chat
 * they leave stays saved in the sidebar. The "New chat" button and the brand ("SubQ Harness") both do exactly this.
 */
export function useStartChat() {
  const { state, newChat } = useChat();
  const router = useRouter();
  const onChat = usePathname() === "/";
  const blank = state.messages.length === 0 && state.pending.length === 0;
  const startChat = () => {
    if (!blank) newChat();
    if (!onChat) router.push("/");
  };
  return { startChat, blank, onChat };
}
