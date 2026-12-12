"use client";

import "@/styles/input-box.css";
import {
  CircleAlert,
  FileText,
  FileVideo,
  Maximize2,
  Minimize2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Telescope,
  Upload,
  X,
} from "lucide-react";
import Image from "next/image";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { compact, perMillionTokens } from "@/lib/format";
import {
  SUBQ_CONTEXT_WINDOW,
  SUBQ_LABEL,
  SUBQ_MODEL,
  SUBQ_PRICE,
} from "@/lib/model";
import { LIMITS } from "@/lib/protocol";
import { useChat } from "../chat/ChatProvider";
import UsageStrip from "./UsageStrip";

// Content taller than this (5 lines × the 26px line-height from input-box.css) unlocks the expand button
const COLLAPSED_MAX_HEIGHT = 130;

// Files are classified by extension: images get a preview, videos and everything else get an icon tile
const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "svg",
  "ico",
];
const VIDEO_EXTENSIONS = [
  "mp4",
  "mov",
  "webm",
  "avi",
  "mkv",
  "m4v",
  "mpeg",
  "mpg",
  "ogv",
  "3gp",
  "flv",
  "wmv",
];
// What SubQ cannot read through its OpenAI-compatible endpoint: refused here, before the upload, with the reason on the tile
// (the server checks again; this only saves the round trip). Only text and PNG, JPEG, GIF and WebP images go through.
const UNREADABLE_EXTENSIONS = [
  ...VIDEO_EXTENSIONS,
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "zip",
  "tar",
  "gz",
  "7z",
  "rar",
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "flac",
  "aac",
  "exe",
  "dmg",
  "iso",
  "bin",
];

const extensionOf = (fileName: string) =>
  fileName.split(".").pop()?.toLowerCase() ?? "";

// The extension decides first: a browser reports `.ts` source files as `video/mp2t`.
const fileKind = (fileName: string, mimeType = "") => {
  const extension = extensionOf(fileName);
  if (IMAGE_EXTENSIONS.includes(extension)) return "image";
  if (VIDEO_EXTENSIONS.includes(extension)) return "video";
  if (mimeType.startsWith("image/")) return "image";
  return "document";
};

// Why a file cannot be sent, or undefined when it can; in: a picked file, out: the short reason shown on its tile.
const problemWith = (file: File): string | undefined => {
  const extension = extensionOf(file.name);
  if (
    UNREADABLE_EXTENSIONS.includes(extension) ||
    file.type.startsWith("audio/") ||
    file.type === "application/pdf"
  )
    return "Not readable";
  const image =
    fileKind(file.name, file.type) === "image" && extension !== "svg";
  if (file.size > (image ? LIMITS.maxImageBytes : LIMITS.maxTextBytes))
    return "Too large";
  return undefined;
};

// An attachment is a dropped File, whose preview is a blob URL (tracked so it can be revoked)
// `progress` (0–1) tracks how much of the file has been read; `status` gates the send button.
type Attachment = {
  id: string;
  name: string;
  kind: "image" | "video" | "document";
  src?: string;
  status: "importing" | "ready" | "error";
  progress: number;
  /** Why a tile failed, shown instead of "Failed". */
  note?: string;
  file?: File;
};

const FILE_EXIT_DURATION = 160;
// Beat between reaching 100% and flipping a tile to ready, so the ring visibly completes
const IMPORT_SETTLE_DELAY = 250;

// Reads a file through in chunks, reporting the fraction read. A file that cannot be read (deleted, permission) fails here, before the send, not in the middle of it.
// Aborting stops the read.
const importFile = async (
  file: File,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
) => {
  const reader = file.stream().getReader();
  signal.addEventListener("abort", () => reader.cancel().catch(() => {}), {
    once: true,
  });

  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    loaded += value.byteLength;
    onProgress(file.size > 0 ? Math.min(loaded / file.size, 1) : 1);
  }
};

let attachmentCounter = 0;

// Sizes the textarea to its content (collapsed) or hands it back to CSS (expanded, height: 100%).
// Returns the content height so callers can check the collapsed-height threshold.
const resizeTextarea = (textarea: HTMLTextAreaElement, expanded: boolean) => {
  textarea.style.height = "auto";
  const contentHeight = textarea.scrollHeight;
  textarea.style.height = expanded ? "" : `${contentHeight}px`;
  return contentHeight;
};

// Fades the top/bottom edges of the container while there is content hidden beyond the textarea's edges.
const syncTextareaFade = (
  textarea: HTMLTextAreaElement,
  container: HTMLElement,
) => {
  const hiddenAbove = textarea.scrollTop > 1;
  const hiddenBelow =
    textarea.scrollTop + textarea.clientHeight < textarea.scrollHeight - 1;
  container.classList.toggle("fade-top", hiddenAbove);
  container.classList.toggle("fade-bottom", hiddenBelow);
};

// Files from a drop, minus folders (which come through as File objects that cannot be read)
const filesFromDrop = (dataTransfer: DataTransfer) =>
  Array.from(dataTransfer.items)
    .filter(
      (item) => item.kind === "file" && !item.webkitGetAsEntry()?.isDirectory,
    )
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);

// True while a script-driven (height) animation runs; the box's own CSS transform transition doesn't count
const isHeightAnimating = (inputBox: HTMLElement) =>
  inputBox
    .getAnimations()
    .some((animation) => !(animation instanceof CSSTransition));

const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Applies a state change that resizes the box (attaching/removing files) and glides the height from the old size to the new one
const animateBoxHeight = (inputBox: HTMLElement | null, mutate: () => void) => {
  if (!inputBox || isHeightAnimating(inputBox) || prefersReducedMotion()) {
    mutate();
    return;
  }

  const from = inputBox.offsetHeight;
  flushSync(mutate);
  const to = inputBox.offsetHeight;
  if (from === to) return;

  inputBox.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: 260,
    easing: "cubic-bezier(0.4, 0, 0.2, 1)",
  });
};

const InputBox = () => {
  const inputBoxRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [showExpandButton, setShowExpandButton] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [removingIds, setRemovingIds] = useState<string[]>([]);
  // Drag state: `isDragging` while files are anywhere over the window, `isOverBox` while they hover the input box itself
  const [isDragging, setIsDragging] = useState(false);
  const [isOverBox, setIsOverBox] = useState(false);
  const dragDepthRef = useRef(0);
  const filesRef = useRef(files);
  const objectUrlsRef = useRef(new Set<string>());
  const importsRef = useRef(new Map<string, AbortController>());
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  // Deep research for the NEXT message only: it switches itself off once that message is sent.
  const [researchOn, setResearchOn] = useState(false);
  const addDrawerRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [showModelDrawer, setShowModelDrawer] = useState(false);
  const { state, send, stop, clearError, projectId, setApprovalMode } =
    useChat();
  const autoAccept = state.approvalMode === "accept-edits";
  const { busy, online, configured, error, draft, researchReady } = state;
  const research = researchOn && researchReady;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const modelDrawerRef = useRef<HTMLDivElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  // Send stays off until every attachment has finished importing (a failed one has to be removed first)
  const hasPendingFiles = files.some((file) => file.status !== "ready");

  // Re-measures after mount and after expand/collapse so the height and the fades stay in sync
  useEffect(() => {
    const textarea = textareaRef.current;
    const container = containerRef.current;
    if (!textarea || !container) return;

    resizeTextarea(textarea, isExpanded);
    syncTextareaFade(textarea, container);
  });

  useEffect(() => {
    filesRef.current = files;
  });

  // The prompt box is where the typing happens: it is ready to type in as soon as the page opens
  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  // Text put here from outside (a suggestion was clicked): shown in the box, ready to edit
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || draft.n === 0) return;
    textarea.value = draft.text;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    const contentHeight = resizeTextarea(textarea, false);
    const overflows = contentHeight > COLLAPSED_MAX_HEIGHT + 1;
    setShowExpandButton(overflows);
    setIsExpanded(false);
    if (containerRef.current) syncTextareaFade(textarea, containerRef.current);
  }, [draft]);

  // Releases the blob previews of dropped files when the box goes away
  useEffect(() => {
    const objectUrls = objectUrlsRef.current;
    const imports = importsRef.current;
    return () => {
      for (const url of objectUrls) URL.revokeObjectURL(url);
      for (const controller of imports.values()) controller.abort();
    };
  }, []);

  // Turns dropped Files into tiles (up to the limit) and starts importing each one
  const addFiles = useCallback((incoming: File[]) => {
    const room = LIMITS.maxFiles - filesRef.current.length;
    const accepted = incoming.slice(0, Math.max(room, 0)).map((file) => {
      const kind = fileKind(file.name, file.type);
      const src = kind === "image" ? URL.createObjectURL(file) : undefined;
      if (src) objectUrlsRef.current.add(src);
      const note = problemWith(file);
      const attachment: Attachment = {
        id: `attachment-${++attachmentCounter}`,
        name: file.name,
        kind,
        src,
        // A file SubQ cannot read never starts importing: its tile fails at once and says why
        status: note ? "error" : "importing",
        progress: 0,
        note,
        file,
      };
      return { file, attachment };
    });
    if (accepted.length === 0) return;

    animateBoxHeight(inputBoxRef.current, () =>
      setFiles((current) => [
        ...current,
        ...accepted.map(({ attachment }) => attachment),
      ]),
    );

    const updateAttachment = (id: string, patch: Partial<Attachment>) => {
      setFiles((current) =>
        current.map((attachment) =>
          attachment.id === id ? { ...attachment, ...patch } : attachment,
        ),
      );
    };

    // Each file imports on its own; a tile flips to ready (or error) independently of the others
    for (const { file, attachment } of accepted) {
      if (attachment.status === "error") continue;
      const controller = new AbortController();
      importsRef.current.set(attachment.id, controller);

      let lastPercent = -1;
      const reportProgress = (fraction: number) => {
        const percent = Math.floor(fraction * 100);
        if (percent === lastPercent) return;
        lastPercent = percent;
        updateAttachment(attachment.id, { progress: fraction });
      };

      importFile(file, controller.signal, reportProgress)
        .then(async () => {
          if (controller.signal.aborted) return;
          updateAttachment(attachment.id, { progress: 1 });
          await new Promise((resolve) =>
            setTimeout(resolve, IMPORT_SETTLE_DELAY),
          );
          if (!controller.signal.aborted)
            updateAttachment(attachment.id, { status: "ready" });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            updateAttachment(attachment.id, {
              status: "error",
              note: "Unreadable",
            });
        })
        .finally(() => importsRef.current.delete(attachment.id));
    }
  }, []);

  // Drag and drop anywhere on the page: the box shows a drop zone while files are dragged in, and takes them on drop
  useEffect(() => {
    const isFileDrag = (event: DragEvent) =>
      event.dataTransfer?.types.includes("Files") ?? false;
    const endDrag = () => {
      dragDepthRef.current = 0;
      setIsDragging(false);
      setIsOverBox(false);
    };

    const handleDragEnter = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      dragDepthRef.current += 1;
      setIsDragging(true);
      setShowAddDrawer(false);
      setShowModelDrawer(false);
    };
    const handleDragOver = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      // Cancelling dragover is what allows the drop (and stops the browser from opening the file)
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setIsOverBox(
        event.target instanceof Node &&
          (inputBoxRef.current?.contains(event.target) ?? false),
      );
    };
    const handleDragLeave = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      // The counter can drift (e.g. a cancelled drag), so leaving through the window edge also ends the drag
      const leftWindow =
        event.clientX <= 0 ||
        event.clientY <= 0 ||
        event.clientX >= window.innerWidth ||
        event.clientY >= window.innerHeight;
      if (dragDepthRef.current === 0 || leftWindow) endDrag();
    };
    const handleDrop = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      endDrag();
      if (event.dataTransfer) addFiles(filesFromDrop(event.dataTransfer));
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    };
  }, [addFiles]);

  // Closes whichever drawer is open on an outside click or Escape
  useEffect(() => {
    if (!showAddDrawer && !showModelDrawer) return;

    const closeDrawers = () => {
      setShowAddDrawer(false);
      setShowModelDrawer(false);
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      const insideDrawer =
        target instanceof Node &&
        [addDrawerRef, addButtonRef, modelDrawerRef, modelButtonRef].some(
          (ref) => ref.current?.contains(target),
        );
      if (!insideDrawer) closeDrawers();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDrawers();
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showAddDrawer, showModelDrawer]);

  // Only one drawer is open at a time
  const handleAddToggle = () => {
    setShowModelDrawer(false);
    setShowAddDrawer((open) => !open);
  };

  const handleModelToggle = () => {
    setShowAddDrawer(false);
    setShowModelDrawer((open) => !open);
  };

  // Sends the typed text and the ready files. Idle: starts a reply. Busy: Enter steers the running reply, Alt+Enter queues it, Ctrl/Cmd+Enter stops it and sends this next.
  const handleSend = async (how?: "queue" | "interrupt") => {
    const textarea = textareaRef.current;
    if (!textarea || sending || hasPendingFiles || !online || !configured)
      return;
    const text = textarea.value.trim();
    const attached = files.flatMap((file) => (file.file ? [file.file] : []));
    if (!text && attached.length === 0) return;
    setSending(true);
    const ok = await send(text, attached, how, { research });
    if (ok) setResearchOn(false);
    setSending(false);
    if (!ok) return;
    textarea.value = "";
    resizeTextarea(textarea, false);
    setIsExpanded(false);
    setShowExpandButton(false);
    if (containerRef.current) syncTextareaFade(textarea, containerRef.current);
    for (const file of filesRef.current)
      if (file.src && objectUrlsRef.current.delete(file.src))
        URL.revokeObjectURL(file.src);
    animateBoxHeight(inputBoxRef.current, () => setFiles([]));
  };

  // Enter sends (Shift+Enter is a new line); Alt+Enter queues for after the running reply; Ctrl/Cmd+Enter stops it and sends this next
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return;
    event.preventDefault();
    void handleSend(
      event.ctrlKey || event.metaKey
        ? "interrupt"
        : event.altKey
          ? "queue"
          : undefined,
    );
  };

  // Files picked with the system dialog join the same list as dropped ones
  const handlePick = (event: ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(event.target.files ?? []));
    event.target.value = "";
    setShowAddDrawer(false);
  };

  const handleTextareaChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const textarea = event.currentTarget;
    const container = containerRef.current;

    const contentHeight = resizeTextarea(textarea, isExpanded);
    if (container) syncTextareaFade(textarea, container);

    // Offer the expand button once the content passes 5 lines, and collapse back when it fits again
    const overflowsCollapsedHeight = contentHeight > COLLAPSED_MAX_HEIGHT + 1;
    setShowExpandButton(overflowsCollapsedHeight);
    if (!overflowsCollapsedHeight) setIsExpanded(false);
  };

  const handleTextareaScroll = (event: UIEvent<HTMLTextAreaElement>) => {
    const container = containerRef.current;
    if (container) syncTextareaFade(event.currentTarget, container);
  };

  const removeFileNow = (id: string) => {
    const src = filesRef.current.find((file) => file.id === id)?.src;
    if (src && objectUrlsRef.current.delete(src)) URL.revokeObjectURL(src);

    animateBoxHeight(inputBoxRef.current, () => {
      setFiles((current) => current.filter((file) => file.id !== id));
      setRemovingIds((current) =>
        current.filter((removingId) => removingId !== id),
      );
    });
  };

  // The tile shrinks and fades first; the box then closes the gap it leaves
  const handleRemoveFile = (id: string) => {
    importsRef.current.get(id)?.abort();
    if (prefersReducedMotion()) {
      removeFileNow(id);
      return;
    }
    setRemovingIds((current) => [...current, id]);
    setTimeout(() => removeFileNow(id), FILE_EXIT_DURATION);
  };

  // Toggles between the collapsed size and the full height with a smooth height animation.
  // Growing applies the expanded class up front so the textarea fills the animating box; shrinking
  // keeps it until the end, so the text window shrinks together with the box instead of snapping first.
  const handleExpandToggle = () => {
    const inputBox = inputBoxRef.current;
    const textarea = textareaRef.current;
    const container = containerRef.current;
    if (!inputBox || !textarea || isHeightAnimating(inputBox)) return;

    const from = inputBox.offsetHeight;
    const easing = "cubic-bezier(0.4, 0, 0.2, 1)";

    if (!isExpanded) {
      flushSync(() => setIsExpanded(true));
      textarea.style.height = "";

      const to = inputBox.offsetHeight;
      if (from === to || prefersReducedMotion()) return;

      const expansion = inputBox.animate(
        [{ height: `${from}px` }, { height: `${to}px` }],
        {
          duration: 300,
          easing,
        },
      );
      expansion.onfinish = () => {
        if (container) syncTextareaFade(textarea, container);
      };
      return;
    }

    // Measure the final collapsed size without disturbing the current state, then restore it
    const contentHeight = resizeTextarea(textarea, true);
    inputBox.classList.remove("expanded");
    textarea.style.height = `${contentHeight}px`;
    const to = inputBox.offsetHeight;
    inputBox.classList.add("expanded");
    textarea.style.height = "";

    // Settle: the textarea snaps to its capped height and the box drops the expanded class in the same frame
    const settle = () => {
      textarea.style.height = `${contentHeight}px`;
      flushSync(() => setIsExpanded(false));
      if (container) syncTextareaFade(textarea, container);
    };

    if (from === to || prefersReducedMotion()) {
      settle();
      return;
    }

    const collapse = inputBox.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      {
        duration: 300,
        easing,
      },
    );
    collapse.onfinish = settle;
  };

  return (
    <div className="input-box-wrapper">
      <div
        ref={addDrawerRef}
        id="add-drawer"
        className={`add-drawer${showAddDrawer ? " open" : ""}`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={handlePick}
        />

        <button
          type="button"
          className="row"
          onClick={() => fileInputRef.current?.click()}
        >
          <Image src="/icons/paper.svg" width={19} height={19} alt="" />
          <div className="extra-info">
            <p>Add photos & files</p>
            <span>Text, code, images</span>
          </div>
        </button>

        {researchReady ? (
          <button
            type="button"
            className="row"
            aria-pressed={researchOn}
            onClick={() => {
              setResearchOn((on) => !on);
              setShowAddDrawer(false);
              textareaRef.current?.focus();
            }}
          >
            <Image src="/icons/expo-1.svg" width={20} height={20} alt="" />
            <div className="extra-info">
              <p>Deep research</p>
              <span>Multi-step, sourced reports</span>
            </div>
            {researchOn && <span className="soon on">On</span>}
          </button>
        ) : (
          <div
            className="row unavailable"
            aria-disabled="true"
            title="Deep research needs TINYFISH_API_KEY in the server's .env"
          >
            <Image src="/icons/expo-1.svg" width={20} height={20} alt="" />
            <div className="extra-info">
              <p>Deep research</p>
              <span>Needs a TinyFish key in .env</span>
            </div>
          </div>
        )}
      </div>

      <div
        ref={inputBoxRef}
        className={`input-box${isExpanded ? " expanded" : ""}${showExpandButton ? " has-expand" : ""}${isDragging ? " dragging" : ""}${isOverBox ? " drag-over" : ""}`}
      >
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-content">
            <div className="drop-icon">
              <Upload size={20} strokeWidth={1.75} />
            </div>
            <p className="drop-title">Drop files to attach</p>
            <span className="drop-hint">Text, code and images</span>
          </div>
        </div>

        <div className="files-input-area">
          {files.map((file) => (
            <div
              className={`attached-file${file.kind === "image" ? "" : ` ${file.kind}`}${removingIds.includes(file.id) ? " removing" : ""}${file.status === "importing" ? " importing" : ""}${file.status === "error" ? " failed" : ""}`}
              key={file.id}
              aria-busy={file.status === "importing"}
              title={file.note ? `${file.name}: ${file.note}` : file.name}
            >
              {file.kind === "image" && file.src ? (
                <Image
                  src={file.src}
                  width={80}
                  height={80}
                  quality={100}
                  alt={file.name}
                />
              ) : file.kind === "video" ? (
                <FileVideo size={28} strokeWidth={1.5} />
              ) : (
                <FileText size={28} strokeWidth={1.5} />
              )}
              <div className="import-status" aria-hidden="true">
                {file.status === "error" ? (
                  <>
                    <CircleAlert size={20} strokeWidth={1.75} />
                    <span>{file.note ?? "Failed"}</span>
                  </>
                ) : (
                  <div className="import-progress">
                    <svg viewBox="0 0 36 36" aria-hidden="true">
                      <circle
                        className="track"
                        cx="18"
                        cy="18"
                        r="15"
                        pathLength="100"
                      />
                      <circle
                        className="bar"
                        cx="18"
                        cy="18"
                        r="15"
                        pathLength="100"
                        strokeDasharray="100"
                        strokeDashoffset={100 - file.progress * 100}
                      />
                    </svg>
                    <span>{Math.floor(file.progress * 100)}%</span>
                  </div>
                )}
              </div>
              <span className="file-name">{file.name}</span>
              <button
                type="button"
                className="remove-file"
                onClick={() => handleRemoveFile(file.id)}
                aria-label={`Remove ${file.name}`}
              >
                <X size={12} strokeWidth={2.5} />
              </button>
            </div>
          ))}
        </div>

        <div className="textarea-container" ref={containerRef}>
          <textarea
            name="input"
            rows={1}
            ref={textareaRef}
            aria-label="Message SubQ"
            placeholder={
              busy
                ? "Steer the reply (Enter) · queue it (Alt+Enter) · stop and send (Ctrl+Enter)"
                : research
                  ? "What should it research?"
                  : "Ask anything…"
            }
            onChange={handleTextareaChange}
            onKeyDown={handleKeyDown}
            onScroll={handleTextareaScroll}
          />
        </div>

        {showExpandButton && (
          <button
            type="button"
            className="circle-button expand"
            onClick={handleExpandToggle}
            aria-label={isExpanded ? "Collapse input" : "Expand input"}
          >
            {isExpanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        )}

        <div className="configurations-area">
          <div className="left-side">
            <button
              type="button"
              ref={addButtonRef}
              className="circle-button add"
              onClick={handleAddToggle}
              aria-label="Add attachments and tools"
              aria-expanded={showAddDrawer}
              aria-controls="add-drawer"
            >
              <Image src="/icons/plus.svg" width={20} height={20} alt="" />
            </button>

            {projectId && (
              <button
                type="button"
                className={`tool-pill${autoAccept ? " active" : ""}`}
                aria-pressed={autoAccept}
                onClick={() =>
                  void setApprovalMode(autoAccept ? "manual" : "accept-edits")
                }
                title={
                  autoAccept
                    ? "Edits to files go ahead without asking (deleting and commands still ask). Click to ask before every change."
                    : "The agent asks before it changes a file or runs a command. Click to let edits go ahead without asking (deleting and commands still ask)."
                }
              >
                {autoAccept ? (
                  <ShieldAlert size={17} strokeWidth={1.75} />
                ) : (
                  <ShieldCheck size={17} strokeWidth={1.75} />
                )}
                <span className="label">
                  {autoAccept ? "Auto-accept edits" : "Asks before changes"}
                </span>
              </button>
            )}
            {research && (
              <button
                type="button"
                className="tool-pill active"
                onClick={() => setResearchOn(false)}
                title="Deep research is on for your next message. Click to turn it off."
              >
                <Telescope size={17} strokeWidth={1.75} />
                <span className="label">Deep research</span>
                <X size={14} strokeWidth={2} />
              </button>
            )}
          </div>

          <div className="right-side">
            <div
              ref={modelDrawerRef}
              id="model-drawer"
              className={`model-drawer${showModelDrawer ? " open" : ""}`}
              role="dialog"
              aria-label="Model details"
            >
              <div className="model-info-title">
                <Image
                  className="logo"
                  src="/subq-icon.svg"
                  width={20}
                  height={20}
                  alt=""
                />
                <p>{SUBQ_LABEL}</p>
                <span>{SUBQ_MODEL}</span>
              </div>
              <dl className="model-facts">
                <dt>Context window</dt>
                <dd>
                  {SUBQ_CONTEXT_WINDOW
                    ? `${compact(SUBQ_CONTEXT_WINDOW)} tokens`
                    : "—"}
                </dd>
                <dt>Input</dt>
                <dd>{perMillionTokens(SUBQ_PRICE.input)}</dd>
                <dt>Output</dt>
                <dd>{perMillionTokens(SUBQ_PRICE.output)}</dd>
                <dt>Cache read</dt>
                <dd>
                  {perMillionTokens(SUBQ_PRICE.cacheRead ?? SUBQ_PRICE.input)}
                </dd>
                <dt>Cache write</dt>
                <dd>
                  {perMillionTokens(SUBQ_PRICE.cacheWrite ?? SUBQ_PRICE.input)}
                </dd>
              </dl>
              <p className="model-note">
                Prices come from model-prices.json and drive the cost shown
                under the prompt box.
              </p>
            </div>

            <button
              type="button"
              ref={modelButtonRef}
              className="model-picker"
              onClick={handleModelToggle}
              aria-label={`Model: ${SUBQ_LABEL}. Show details`}
              aria-expanded={showModelDrawer}
              aria-controls="model-drawer"
            >
              <Image
                className="logo"
                src="/subq-icon.svg"
                width={16}
                height={16}
                alt=""
              />
              {SUBQ_LABEL}
            </button>

            {busy && (
              <button
                type="button"
                className="circle-button stop-button"
                onClick={stop}
                aria-label="Stop"
                title="Stop the running reply"
              >
                <Square size={14} fill="currentColor" />
              </button>
            )}

            <button
              type="button"
              className="circle-button send"
              disabled={hasPendingFiles || sending || !online || !configured}
              onClick={() => void handleSend()}
              aria-label={busy ? "Steer" : "Send"}
              title={
                !configured
                  ? "SUBQ_API_KEY is missing from .env"
                  : !online
                    ? "The server is not reachable"
                    : hasPendingFiles
                      ? "Waiting for files (remove any that failed)"
                      : busy
                        ? "Steer the running reply (Alt+Enter queues it)"
                        : "Send"
              }
            >
              <Image src="/icons/arrow-up.svg" width={20} height={20} alt="" />
            </button>
          </div>
        </div>
      </div>
      {error ? (
        <button
          type="button"
          className="input-error"
          onClick={clearError}
          title="Dismiss"
        >
          {error}
        </button>
      ) : null}
      <UsageStrip />
    </div>
  );
};

export default InputBox;
