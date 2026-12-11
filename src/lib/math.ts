// Prepares a model's Markdown for math rendering (remark-math + rehype-katex). Pure, so it is tested without a browser.
//
// remark-math understands `$...$` and `$$...$$`. Models also write `\(...\)` and `\[...\]`, and they write prices ("$0.10 and $0.50"), which remark-math would read
// as math between the two dollar signs. This turns the first into the second and keeps the third as text, and never touches code.

interface Piece {
  code: boolean;
  text: string;
}

// Splits text into code and plain pieces; their concatenation is the original. Fenced blocks (``` or ~~~) run to their closing fence, or to the end: a reply that is
// still streaming has an open fence. Inline code spans are a run of backticks up to the next run of the same length.
function splitCode(text: string): Piece[] {
  const pieces: Piece[] = [];
  let plain = "";
  let code = "";
  let fence: { char: string; size: number } | null = null;

  for (const line of text.split(/(?<=\n)/)) {
    if (fence) {
      code += line;
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?\n?$/.exec(line);
      if (close?.[1]?.[0] === fence.char && close[1].length >= fence.size) {
        pieces.push({ code: true, text: code });
        code = "";
        fence = null;
      }
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open?.[1]) {
      pieces.push(...splitInline(plain));
      plain = "";
      fence = { char: open[1][0] ?? "`", size: open[1].length };
      code = line;
      continue;
    }
    plain += line;
  }
  if (code) pieces.push({ code: true, text: code });
  pieces.push(...splitInline(plain));
  return pieces;
}

function splitInline(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (text[j] === "`") j++;
    const size = j - i;
    let close = -1;
    for (let k = j; k < text.length; ) {
      if (text[k] !== "`") {
        k++;
        continue;
      }
      let m = k;
      while (text[m] === "`") m++;
      if (m - k === size) {
        close = m;
        break;
      }
      k = m;
    }
    if (close === -1) {
      i = j; // a run of backticks with no partner is plain text
      continue;
    }
    if (i > last) out.push({ code: false, text: text.slice(last, i) });
    out.push({ code: true, text: text.slice(i, close) });
    last = i = close;
  }
  if (last < text.length) out.push({ code: false, text: text.slice(last) });
  return out;
}

const SPACE = /\s/;
const DIGIT = /[0-9]/;

/**
 * Escapes a `$` that is plainly money, so "costs $5 and $10" is not read as the math "5 and ". Pandoc's rule decides: a `$` opens math only when the next `$` could close it,
 * and a closing `$` has no whitespace before it and no digit after it. `$$` runs and `\$` are left alone.
 */
function escapeCurrency(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch !== "$") {
      out += ch;
      i++;
      continue;
    }
    if (text[i + 1] === "$") {
      let j = i;
      while (text[j] === "$") j++;
      out += text.slice(i, j);
      i = j;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined || SPACE.test(next)) {
      out += ch;
      i++;
      continue;
    }
    // The next single `$` in the same paragraph is the only candidate for closing this one.
    const paragraphEnd = text.indexOf("\n\n", i);
    const limit = paragraphEnd === -1 ? text.length : paragraphEnd;
    let close = -1;
    for (let j = i + 1; j < limit; j++) {
      if (text[j] === "\\") {
        j++;
      } else if (text[j] === "$") {
        if (text[j + 1] === "$") j++;
        else {
          close = j;
          break;
        }
      }
    }
    if (close === -1) {
      out += ch; // never closed: plain text already
      i++;
      continue;
    }
    const before = text[close - 1] ?? " ";
    const after = text[close + 1] ?? " ";
    if (SPACE.test(before) || DIGIT.test(after)) {
      out += "\\$"; // money
      i++;
      continue;
    }
    out += text.slice(i, close + 1); // a real pair: keep it whole
    i = close + 1;
  }
  return out;
}

// `\[ ... \]`, `\( ... \)` and `$$ ... $$` in the shapes models write them, as remark-math's own forms: `$...$` inline, and a `$$` fence on its own lines for display math.
function normalizeMath(text: string): string {
  let out = text;

  // \[ ... \] at the start of a line: a display block (the fence keeps the line's indent, so it stays inside a list item)
  out = out.replace(
    /^([ \t]*)\\\[([\s\S]*?)\\\]/gm,
    (_all, indent: string, inner: string) =>
      `${indent}$$\n${indent}${inner.trim()}\n${indent}$$\n`,
  );
  // \[ ... \] in the middle of a line
  out = out.replace(/\\\[([^\n]*?)\\\]/g, (all, inner: string) =>
    inner.trim() ? `$$${inner.trim()}$$` : all,
  );
  // \( ... \)
  out = out.replace(/\\\(([^\n]*?)\\\)/g, (all, inner: string) =>
    inner.trim() ? `$${inner.trim()}$` : all,
  );

  // $$ ... $$ opening at the start of a line, however it is spread over lines: always the fence form (a fence line may hold nothing else)
  out = out.replace(
    /^([ \t]*)\$\$([^$]*?)\$\$/gm,
    (match, indent: string, inner: string, offset: number, whole: string) => {
      if (/\n[ \t]*\n/.test(inner) || !inner.trim()) return match;
      const after = whole[offset + match.length];
      return `${indent}$$\n${indent}${inner.trim()}\n${indent}$$${after === undefined || after === "\n" ? "" : "\n"}`;
    },
  );

  // A `$$` block that is still being written (no closing yet) stays plain text until it closes, so half an equation is never drawn as an error.
  const openers = [...out.matchAll(/^[ \t]*\$\$/gm)];
  if (openers.length % 2 === 1) {
    const last = openers.at(-1);
    if (last?.index !== undefined) {
      const at = last.index + last[0].indexOf("$$");
      out = `${out.slice(0, at)}\\$\\$${out.slice(at + 2)}`;
    }
  }
  return out;
}

/** The text react-markdown should get: math in forms remark-math reads, money left as text, code untouched. */
export function prepareMarkdown(text: string): string {
  if (!text.includes("$") && !text.includes("\\")) return text;
  return splitCode(text)
    .map((piece) =>
      piece.code ? piece.text : normalizeMath(escapeCurrency(piece.text)),
    )
    .join("");
}
