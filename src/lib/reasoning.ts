// SubQ sometimes returns a reply's reasoning ENCRYPTED: instead of words, the `reasoning` field carries one opaque token that begins `rt1.0.` and continues in base64
// (about a third of requests in testing; the same prompt and request come back readable or opaque at random). It is meant for the model, not for people, and the SDK passes
// it on like any other reasoning text, so it would be shown as thousands of characters of gibberish. These helpers recognize it so it is never shown as thinking.

// The token: "rt", a version (1.0), a dot, then base64 / base64url characters.
const BASE64 = "[A-Za-z0-9+/_=-]";
const OPAQUE_START = new RegExp(`^\\s*rt\\d+\\.\\d+\\.${BASE64}{6,}`);
// Still possibly the start of one: a first piece can be as short as "r" or "rt1.0".
const MAYBE_OPAQUE_START = new RegExp(
  `^\\s*r(t(\\d+(\\.(\\d+(\\.${BASE64}{0,5})?)?)?)?)?$`,
);
const OPAQUE_ANYWHERE = new RegExp(`\\s*rt\\d+\\.\\d+\\.${BASE64}{16,}`, "g");

/** What the beginning of a reasoning stream is: an opaque token, ordinary text, or too short to tell yet. */
export function classifyReasoningStart(
  start: string,
): "opaque" | "text" | "unknown" {
  if (OPAQUE_START.test(start)) return "opaque";
  return MAYBE_OPAQUE_START.test(start) ? "unknown" : "text";
}

/**
 * Filters a reasoning stream piece by piece. Readable words pass through; once the stream turns out to be an opaque token (at its start, or a later piece that starts one),
 * nothing more is passed on and `hidden` is true. While the first piece is too short to tell, it is held back (a normal start such as "We need" is released as soon as it is clear).
 */
export class ReasoningFilter {
  private held = "";
  private decided = false;
  /** The reasoning is, or contains, an opaque token that is not being shown. */
  hidden = false;

  /** One streamed piece in; out: the readable text to show now (maybe empty), and whether hiding just began. */
  push(piece: string): { show: string; becameHidden: boolean } {
    if (this.hidden) return { show: "", becameHidden: false };
    if (!this.decided) {
      this.held += piece;
      const kind = classifyReasoningStart(this.held);
      if (kind === "unknown") return { show: "", becameHidden: false };
      this.decided = true;
      const text = this.held;
      this.held = "";
      if (kind === "opaque") {
        this.hidden = true;
        return { show: "", becameHidden: true };
      }
      return { show: text, becameHidden: false };
    }
    if (classifyReasoningStart(piece) === "opaque") {
      this.hidden = true;
      return { show: "", becameHidden: true };
    }
    return { show: piece, becameHidden: false };
  }

  /** The reply ended: anything still held back while the start was unclear was plain text after all. */
  flush(): string {
    const rest = this.held;
    this.held = "";
    this.decided = true;
    return rest;
  }
}

/** Saved reasoning with any opaque token taken out; `hidden` says one was there. In: a stored thinking text, out: the readable part. */
export function withoutOpaqueReasoning(text: string): {
  text: string;
  hidden: boolean;
} {
  const readable = text.replace(OPAQUE_ANYWHERE, "");
  return { text: readable.trim(), hidden: readable.length !== text.length };
}
