import fs from "node:fs";
import path from "node:path";

/** Writes JSON atomically via a same-directory temp file (`0600`) and rename, creating parent folders (`0700`) if missing. */
export function writeJsonAtomic(
  file: string,
  value: unknown,
  pretty = false,
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  const text = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  fs.writeFileSync(tmp, `${text}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Writes a text file atomically the same way (same-directory temp file `0600`, rename, parent folders `0700`): a reader sees the old text or the new, never half of it. */
export function writeTextAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
