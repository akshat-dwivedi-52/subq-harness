"use client";

import "@/styles/attachment-thumbs.css";
import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";

/** One picture of a message: its file name and where to fetch it. */
export interface Thumb {
  name: string;
  src: string;
}

const Picture = ({
  thumb,
  className,
  style,
  onLoad,
  onError,
}: {
  thumb: Thumb;
  className?: string;
  style?: CSSProperties;
  onLoad?: (size: { w: number; h: number }) => void;
  onError?: () => void;
}) => (
  // biome-ignore lint/performance/noImgElement: the picture comes from the attachment route, not the Next image optimizer
  <img
    src={thumb.src}
    alt={thumb.name}
    className={className}
    decoding="async"
    draggable={false}
    style={style}
    onLoad={(e) =>
      onLoad?.({
        w: e.currentTarget.naturalWidth,
        h: e.currentTarget.naturalHeight,
      })
    }
    onError={onError}
  />
);

/** The picture shown big: sized to the window (small ones up to 3x), a click zooms to twice that (scrolls) and back, arrows move between a message's pictures. */
const Viewer = ({
  thumbs,
  start,
  onClose,
}: {
  thumbs: Thumb[];
  start: number;
  onClose: () => void;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(start);
  const [zoomed, setZoomed] = useState(false);
  const [broken, setBroken] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const thumb = thumbs[index] ?? thumbs[0];

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const go = (to: number) => {
    setIndex((to + thumbs.length) % thumbs.length);
    setZoomed(false);
    setBroken(false);
    setSize(null);
  };

  if (!thumb) return null;
  return (
    <dialog
      ref={ref}
      className="lightbox"
      aria-label={`Picture ${index + 1} of ${thumbs.length}: ${thumb.name}`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) ref.current?.close();
      }}
      onKeyDown={(e) => {
        if (thumbs.length < 2) return;
        if (e.key === "ArrowRight") go(index + 1);
        if (e.key === "ArrowLeft") go(index - 1);
      }}
    >
      <div className="lightbox-bar">
        <span className="lightbox-caption">
          {thumb.name}
          {thumbs.length > 1 ? ` · ${index + 1} / ${thumbs.length}` : ""}
        </span>
      </div>
      <button
        type="button"
        className="lightbox-close"
        aria-label="Close"
        onClick={() => ref.current?.close()}
      >
        <X size={18} />
      </button>
      {thumbs.length > 1 && (
        <>
          <button
            type="button"
            className="lightbox-nav prev"
            aria-label="Previous picture"
            onClick={() => go(index - 1)}
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            className="lightbox-nav next"
            aria-label="Next picture"
            onClick={() => go(index + 1)}
          >
            <ChevronRight size={22} />
          </button>
        </>
      )}
      <div className={`lightbox-stage${zoomed ? " zoomed" : ""}`}>
        {broken ? (
          <div className="lightbox-broken">
            <ImageOff size={28} />
            <span>This picture cannot be shown</span>
          </div>
        ) : (
          <button
            type="button"
            className="lightbox-zoom"
            aria-label={zoomed ? "Zoom out" : "Zoom in"}
            onClick={() => setZoomed((z) => !z)}
          >
            <Picture
              thumb={thumb}
              style={
                {
                  "--nw": size?.w ?? 1,
                  "--nh": size?.h ?? 1,
                  "--z": zoomed ? 2 : 1,
                  visibility: size ? "visible" : "hidden",
                } as CSSProperties
              }
              onLoad={setSize}
              onError={() => setBroken(true)}
            />
          </button>
        )}
      </div>
    </dialog>
  );
};

/** The pictures of one message as 50 x 50 tiles (cropped to fill, never stretched); a click opens the big view. */
const AttachmentThumbs = ({ thumbs }: { thumbs: Thumb[] }) => {
  const [open, setOpen] = useState<number | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());

  return (
    <>
      <div className="attachment-thumbs">
        {thumbs.map((thumb, i) => (
          <button
            type="button"
            className="attachment-thumb"
            // biome-ignore lint/suspicious/noArrayIndexKey: the same picture can be attached twice; the list never reorders
            key={`${i}-${thumb.src.slice(-24)}`}
            title={thumb.name}
            aria-label={`View ${thumb.name}`}
            onClick={() => setOpen(i)}
          >
            {failed.has(thumb.src) ? (
              <ImageOff size={18} />
            ) : (
              <Picture
                thumb={thumb}
                onError={() => setFailed((f) => new Set(f).add(thumb.src))}
              />
            )}
          </button>
        ))}
      </div>
      {open !== null && (
        <Viewer thumbs={thumbs} start={open} onClose={() => setOpen(null)} />
      )}
    </>
  );
};

export default AttachmentThumbs;
