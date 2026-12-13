// Turns the files of a prompt-box upload into what the model can read. SubQ is reached through the SDK's OpenAI-compatible adapter, which takes text and images:
// PDFs, audio and video fail before the network, so they are refused here with a message that says what to do instead.
import { type ContentPart, sniffMimeType } from "agent-accelerator";
import { type AttachmentInfo, LIMITS } from "@/lib/protocol";

/** A refusal the person can act on (wrong kind of file, too big). Becomes an HTTP 4xx with this message. */
export class AttachmentError extends Error {
  readonly status: number;
  constructor(message: string, status = 415) {
    super(message);
    this.status = status;
  }
}

const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** A text file is wrapped in these tags, so the model sees where it starts and ends and the history can show a chip instead of the whole file. */
const OPEN = (name: string): string =>
  `<attached_file name="${name.replace(/["<>\r\n]/g, "_")}">`;
const CLOSE = "</attached_file>";
export const ATTACHED_FILE =
  /<attached_file name="([^"]*)">[\s\S]*?<\/attached_file>/g;

const decoder = new TextDecoder("utf-8", { fatal: true });

// Text means: valid UTF-8 with no NUL bytes. Source files, logs, CSV, JSON and so on pass whatever their extension (or the browser's guess at a MIME type) says.
function asText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

/** Builds the model's prompt from the typed text and the uploaded files; in: the form's fields, out: the prompt, and what the chat shows next to the message. */
export async function buildPrompt(
  text: string,
  files: File[],
  addImage?: (part: ContentPart) => string | undefined,
): Promise<{ prompt: string | ContentPart[]; attachments: AttachmentInfo[] }> {
  if (files.length === 0) return { prompt: text, attachments: [] };
  if (files.length > LIMITS.maxFiles)
    throw new AttachmentError(
      `At most ${LIMITS.maxFiles} files per message.`,
      413,
    );

  const parts: ContentPart[] = [
    { type: "text", text: text || "See the attached file(s)." },
  ];
  const attachments: AttachmentInfo[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffMimeType(bytes) ?? file.type;
    if (IMAGE_TYPES.has(mime)) {
      if (bytes.byteLength > LIMITS.maxImageBytes)
        throw new AttachmentError(
          `"${file.name}" is over the ${LIMITS.maxImageBytes / 1024 / 1024} MB limit for images.`,
          413,
        );
      const image: ContentPart = {
        type: "image",
        image: bytes,
        mimeType: mime,
      };
      const src = addImage?.(image);
      parts.push(image);
      attachments.push({
        name: file.name,
        kind: "image",
        ...(src ? { src } : {}),
      });
      continue;
    }
    const content = asText(bytes);
    if (content === undefined)
      throw new AttachmentError(
        `"${file.name}" is not a text file or an image (PNG, JPEG, GIF, WebP). SubQ reads those two; paste the text of a PDF or document instead.`,
      );
    if (bytes.byteLength > LIMITS.maxTextBytes)
      throw new AttachmentError(
        `"${file.name}" is over the ${LIMITS.maxTextBytes / 1024 / 1024} MB limit for text files.`,
        413,
      );
    parts.push({
      type: "text",
      text: `${OPEN(file.name)}\n${content.replaceAll(CLOSE, "<\\/attached_file>")}\n${CLOSE}`,
    });
    attachments.push({ name: file.name, kind: "text" });
  }
  return { prompt: parts, attachments };
}
