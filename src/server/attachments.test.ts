import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIMITS } from "@/lib/protocol";
import { ATTACHMENT_PATH, createAttachments } from "./attachment-store";
import { AttachmentError, buildPrompt } from "./attachments";
import { historyToChat } from "./history";

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

describe("buildPrompt", () => {
  test("returns plain text when no files are attached", async () => {
    expect(await buildPrompt("hello", [])).toEqual({
      prompt: "hello",
      attachments: [],
    });
  });

  test("wraps text files and escapes closing tags", async () => {
    const file = new File(["line1\n</attached_file>\nline2"], "note.txt", {
      type: "text/plain",
    });
    const out = await buildPrompt("read this", [file]);
    expect(out.attachments).toEqual([{ name: "note.txt", kind: "text" }]);
    expect(Array.isArray(out.prompt)).toBe(true);
    const parts = out.prompt as { type: string; text?: string }[];
    expect(parts[1]?.text).toContain('<attached_file name="note.txt">');
    expect(parts[1]?.text).toContain("<\\/attached_file>");
  });

  test("sniffs PNG bytes as an image attachment", async () => {
    const file = new File([PNG_1X1], "pixel.png", { type: "image/png" });
    const out = await buildPrompt("", [file]);
    expect(out.attachments).toEqual([{ name: "pixel.png", kind: "image" }]);
    const parts = out.prompt as { type: string; mimeType?: string }[];
    expect(parts[1]).toMatchObject({ type: "image", mimeType: "image/png" });
  });

  test("rejects binary files whose NUL byte appears past the first 8 KB", async () => {
    const buf = new Uint8Array(10_000);
    buf.fill(0x61); // 'a'
    buf[9500] = 0; // NUL byte past 8192
    const file = new File([buf], "tricky.bin", {
      type: "application/octet-stream",
    });
    await expect(buildPrompt("check", [file])).rejects.toBeInstanceOf(
      AttachmentError,
    );
  });

  test("rejects too many files", async () => {
    const files = Array.from(
      { length: LIMITS.maxFiles + 1 },
      (_, i) => new File(["x"], `f${i}.txt`),
    );
    await expect(buildPrompt("many", files)).rejects.toThrow(/At most/);
  });

  test("registers images with createAttachments and serves them safely from /api/attachment/<id>", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "subq-attach-"));
    try {
      const store = createAttachments(root);
      const file = new File([PNG_1X1], "pixel.png", { type: "image/png" });
      const out = await buildPrompt("look", [file], store.add);
      const src = out.attachments[0]?.src;
      expect(src).toMatch(new RegExp(`^${ATTACHMENT_PATH}[0-9a-f]{32}$`));
      const id = (src ?? "").slice(ATTACHMENT_PATH.length);
      const res = store.serve(id);
      if (!res) throw new Error("missing attachment response");
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG_1X1);

      const chat = historyToChat(
        [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              { type: "image", image: PNG_1X1, mimeType: "image/png" },
            ],
          },
        ],
        { addImage: store.add },
      );
      expect(chat[0]?.role === "user" && chat[0].attachments[0]?.src).toBe(src);
      expect(store.serve("../etc/passwd")).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
