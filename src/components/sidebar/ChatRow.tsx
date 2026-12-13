"use client";

import { Ellipsis, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cleanTitle, TITLE_MAX } from "@/lib/chats";
import type { ChatSummary } from "@/lib/protocol";
import { useChat } from "../chat/ChatProvider";

const MENU_WIDTH = 220;
const MENU_HEIGHT = 156;

interface MenuSpot {
  top?: number;
  bottom?: number;
  left: number;
}

/** One saved chat: opens on click; a menu (pin, rename, delete) on the dots; renames in place; deletes after a second, explicit step. */
const ChatRow = ({
  chat,
  active,
  onOpen,
}: {
  chat: ChatSummary;
  active: boolean;
  onOpen: (id: string) => void;
}) => {
  const { pinChat, renameChat, deleteChat } = useChat();
  const [spot, setSpot] = useState<MenuSpot | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const openButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Enter and the blur that follows it must not both save.
  const editDone = useRef(false);
  const refocusRowAfterEdit = useRef(false);

  const closeMenu = useCallback((refocus = false) => {
    setSpot(null);
    setConfirming(false);
    if (refocus) menuButton.current?.focus();
  }, []);

  const openMenu = () => {
    const button = menuButton.current;
    if (!button) return;
    const r = button.getBoundingClientRect();
    // Under the dots, right edges aligned; anchored above them when there is no room below so taller confirm views stay above the bottom edge.
    const below = r.bottom + 6 + MENU_HEIGHT <= window.innerHeight;
    setSpot({
      top: below ? r.bottom + 6 : undefined,
      bottom: below ? undefined : Math.max(8, window.innerHeight - r.top + 6),
      left: Math.max(
        8,
        Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8),
      ),
    });
  };

  // An open menu closes on an outside click, Escape, or when anything moves under it.
  useEffect(() => {
    if (!spot) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !menu.current?.contains(target) &&
        !menuButton.current?.contains(target)
      )
        closeMenu();
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") closeMenu(true);
    };
    const away = () => closeMenu();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    window.addEventListener("resize", away);
    window.addEventListener("scroll", away, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
      window.removeEventListener("resize", away);
      window.removeEventListener("scroll", away, true);
    };
  }, [spot, closeMenu]);

  // Keyboard: the first item gets focus when the menu opens (and again when it switches to the delete question), arrows move between items.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `confirming` is a trigger, not an input
  useEffect(() => {
    if (spot) menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [spot, confirming]);

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? []),
    ];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? at + 1 : at - 1;
    items[(next + items.length) % items.length]?.focus();
  };

  useEffect(() => {
    if (!editing && refocusRowAfterEdit.current) {
      refocusRowAfterEdit.current = false;
      openButton.current?.focus();
    }
  }, [editing]);

  const commitRename = (value: string, refocus = false) => {
    if (editDone.current) return;
    editDone.current = true;
    refocusRowAfterEdit.current = refocus;
    setEditing(false);
    const title = cleanTitle(value);
    if (title && title !== chat.title) void renameChat(chat.id, title);
  };

  if (editing)
    return (
      <li className="chat-row">
        <input
          className="chat-rename"
          defaultValue={chat.title}
          maxLength={TITLE_MAX}
          aria-label="Chat name"
          // biome-ignore lint/a11y/noAutofocus: the person just chose Rename; the field is the whole point of the row now
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => commitRename(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter")
              commitRename(event.currentTarget.value, true);
            if (event.key === "Escape") {
              editDone.current = true;
              refocusRowAfterEdit.current = true;
              setEditing(false);
            }
          }}
        />
      </li>
    );

  return (
    <li className={`chat-row${spot ? " menu-open" : ""}`}>
      <button
        ref={openButton}
        type="button"
        className="chat-open"
        aria-current={active ? "page" : undefined}
        title={chat.title}
        onClick={() => onOpen(chat.id)}
      >
        {chat.pinned && (
          <Pin
            className="chat-pin"
            size={12}
            strokeWidth={1.85}
            aria-hidden="true"
          />
        )}
        <span className="chat-title">{chat.title}</span>
      </button>
      {chat.busy && (
        <span className="chat-busy" role="img" aria-label="Writing a reply" />
      )}
      <button
        type="button"
        ref={menuButton}
        className="chat-menu-btn"
        aria-label={`Options for ${chat.title}`}
        aria-haspopup="menu"
        aria-expanded={spot !== null}
        onClick={() => (spot ? closeMenu() : openMenu())}
      >
        <Ellipsis size={16} strokeWidth={1.75} />
      </button>

      {spot &&
        createPortal(
          <div
            ref={menu}
            className="chat-menu"
            role="menu"
            aria-label={`Options for ${chat.title}`}
            style={{
              top: spot.top,
              bottom: spot.bottom,
              left: spot.left,
              width: MENU_WIDTH,
            }}
            onKeyDown={onMenuKey}
          >
            {confirming ? (
              <div className="chat-confirm">
                <p>Delete this chat?</p>
                <span>It and its whole history are removed for good.</span>
                <div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => closeMenu(true)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="danger solid"
                    disabled={deleting}
                    onClick={async () => {
                      setDeleting(true);
                      const ok = await deleteChat(chat.id);
                      setDeleting(false);
                      if (!ok) closeMenu();
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    void pinChat(chat.id, !chat.pinned);
                  }}
                >
                  {chat.pinned ? (
                    <PinOff size={16} strokeWidth={1.75} />
                  ) : (
                    <Pin size={16} strokeWidth={1.75} />
                  )}
                  {chat.pinned ? "Unpin" : "Pin to top"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    editDone.current = false;
                    setEditing(true);
                  }}
                >
                  <Pencil size={16} strokeWidth={1.75} />
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => setConfirming(true)}
                >
                  <Trash2 size={16} strokeWidth={1.75} />
                  Delete
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </li>
  );
};

export default ChatRow;
