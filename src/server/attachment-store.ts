// The pictures of the conversation, so the screen can draw them: each image part is registered here under an id made from its bytes (or file path)
// and served at GET /api/attachment/<id>. Only raster images are served (never SVG, which can carry script), and files on disk are read only from inside the sessions folder.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ContentPart } from "agent-accelerator";
import { HOME_DIR } from "./subq";

/** Where the screen fetches a registered picture. */
export const ATTACHMENT_PATH = "/api/attachment/";

const RASTER = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const ID = /^[0-9a-f]{32}$/;

type Entry =
  | { kind: "bytes"; bytes: Uint8Array; mime: string }
  | { kind: "file"; file: string; mime: string };

export interface Attachments {
  /** Registers an image part; out: the path to fetch it at, or undefined when the screen cannot draw it (not a raster image or outside the sessions folder). */
  add(part: ContentPart): string | undefined;
  /** The reply for GET /api/attachment/<id>, or undefined when that id is not registered or its file is gone. */
  serve(id: string): Response | undefined;
  /** Forgets every registered picture. */
  clear(): void;
}

const idOf = (content: Uint8Array | string): string =>
  createHash("sha256").update(content).digest("hex").slice(0, 32);

function fromDataUrl(
  value: string,
): { mime: string; bytes: Uint8Array } | undefined {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(value);
  if (!m?.[1] || !m[2]) return undefined;
  return { mime: m[1].toLowerCase(), bytes: Buffer.from(m[2], "base64") };
}

/** A registry whose files on disk may only come from `root` (the folder the sessions keep their media in). */
export function createAttachments(root: string): Attachments {
  const entries = new Map<string, Entry>();
  const base = path.resolve(root);

  return {
    add(part) {
      if (part.type !== "image") return undefined;
      const raw: unknown = part.image;
      const given = part.mimeType?.toLowerCase();
      let entry: Entry | undefined;
      let id = "";
      if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
        const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        const mime = given ?? "";
        if (RASTER.has(mime)) {
          id = idOf(bytes);
          entry = { kind: "bytes", bytes, mime };
        }
      } else if (typeof raw === "string") {
        const url = fromDataUrl(raw);
        if (url) {
          const mime = given ?? url.mime;
          if (RASTER.has(mime)) {
            id = idOf(url.bytes);
            entry = { kind: "bytes", bytes: url.bytes, mime };
          }
        } else if (path.isAbsolute(raw)) {
          const file = path.resolve(raw);
          const ext = path.extname(file).slice(1).toLowerCase();
          const mime = given ?? EXT_MIME[ext] ?? "";
          if (file.startsWith(base + path.sep) && RASTER.has(mime)) {
            id = idOf(file);
            entry = { kind: "file", file, mime };
          }
        }
      }
      if (!entry) return undefined;
      entries.set(id, entry);
      return `${ATTACHMENT_PATH}${id}`;
    },

    serve(id) {
      const entry = ID.test(id) ? entries.get(id) : undefined;
      if (!entry) return undefined;
      const headers: Record<string, string> = {
        "Content-Type": entry.mime,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      };
      if (entry.kind === "bytes") {
        return new Response(new Uint8Array(entry.bytes), { headers });
      }
      try {
        const real = fs.realpathSync(entry.file);
        const realBase = fs.realpathSync(base);
        if (!real.startsWith(realBase + path.sep)) return undefined;
        return new Response(Bun.file(real), { headers });
      } catch {
        return undefined;
      }
    },

    clear() {
      entries.clear();
    },
  };
}

const holder = globalThis as typeof globalThis & {
  __subqAttachments?: Attachments;
};
holder.__subqAttachments ??= createAttachments(path.join(HOME_DIR, "sessions"));

/** Shared attachment store across route handlers (same globalThis pattern as registry). */
export const attachmentStore: Attachments = holder.__subqAttachments;
