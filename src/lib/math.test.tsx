import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { prepareMarkdown } from "./math";

// The real pipeline, exactly as the chat uses it (see components/chat/Markdown.tsx).
const render = (markdown: string): string =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: "ignore" }]]}
    >
      {prepareMarkdown(markdown)}
    </ReactMarkdown>,
  );
const mathCount = (html: string) => (html.match(/class="katex"/g) ?? []).length;

describe("money is text, not math", () => {
  test.each([
    ["costs $5 and $10 in total", "costs \\$5 and $10 in total"],
    [
      "input $0.10 and output $0.50 per 1M",
      "input \\$0.10 and output $0.50 per 1M",
    ],
    ["between $5-$10", "between \\$5-$10"],
    ["I paid $5 for a $3 coffee", "I paid \\$5 for a $3 coffee"],
    ["only $5 here", "only $5 here"],
  ])("%s", (input, expected) => {
    expect(prepareMarkdown(input)).toBe(expected);
    expect(mathCount(render(input))).toBe(0);
  });

  test("money next to real math: only the math renders", () => {
    const html = render("A $5 fee, and $x^2$ grows; then $10 more.");
    expect(mathCount(html)).toBe(1);
    expect(html).toContain("A $5 fee");
    expect(html).toContain("$10 more");
  });

  test("an escaped dollar stays as the model wrote it", () => {
    expect(prepareMarkdown("pay \\$5 and \\$6")).toBe("pay \\$5 and \\$6");
  });
});

describe("math in the forms models write", () => {
  test("$...$ and $$...$$ render", () => {
    expect(mathCount(render("Cost is $O(n^2 d)$ for dense."))).toBe(1);
    const html = render(
      "Attention:\n\n$$\n\\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt d}\\right)V\n$$\n\nDone.",
    );
    expect(html).toContain("katex-display");
  });

  test("math that starts with a digit is not mistaken for money", () => {
    expect(
      mathCount(render("FLOPs are $2n^2d$ dense and $2nwd$ windowed.")),
    ).toBe(2);
  });

  test("\\( ... \\) becomes inline math", () => {
    expect(prepareMarkdown("so \\( x + 1 \\) holds")).toBe("so $x + 1$ holds");
    expect(mathCount(render("so \\(x^2\\) holds"))).toBe(1);
  });

  test("\\[ ... \\] becomes a display block, keeping its indent", () => {
    expect(prepareMarkdown("\\[\nx = y\n\\]")).toBe("$$\nx = y\n$$\n");
    expect(prepareMarkdown("  \\[ x = y \\]")).toBe("  $$\n  x = y\n  $$\n");
    expect(render("Look:\n\n\\[\n\\frac{a}{b}\n\\]\n\nok")).toContain(
      "katex-display",
    );
  });

  test("$$ on one line, or spread with text on the fence lines, becomes a proper display block", () => {
    expect(prepareMarkdown("$$ a = b $$")).toBe("$$\na = b\n$$");
    expect(prepareMarkdown("$$ a =\n b $$\nafter")).toBe(
      "$$\na =\n b\n$$\nafter",
    );
    expect(render("$$ a = b $$")).toContain("katex-display");
    expect(render("$$ a =\n b $$")).toContain("katex-display");
  });

  test("an equation still being streamed stays text until it closes", () => {
    expect(prepareMarkdown("Soon:\n\n$$\n\\frac{a")).toBe(
      "Soon:\n\n\\$\\$\n\\frac{a",
    );
    expect(mathCount(render("Soon:\n\n$$\n\\frac{a"))).toBe(0);
    expect(mathCount(render("Soon:\n\n$$\n\\frac{a}{b}\n$$"))).toBe(1);
  });

  test("a bad formula is shown as its source, not as a crash", () => {
    expect(() => render("$\\notacommand{$")).not.toThrow();
  });
});

describe("code is never touched", () => {
  test("fenced and inline code keep their dollars and backslashes", () => {
    const text =
      "Run `echo $5 and $10` now:\n\n```bash\nprice=$5; cost=$10\nprintf '\\(x\\)'\n```\n\n~~~\n$$ not math $$\n~~~\n";
    expect(prepareMarkdown(text)).toBe(text);
    expect(mathCount(render(text))).toBe(0);
  });

  test("an unclosed fence (a reply still streaming) protects what follows", () => {
    const text = "```js\nconst a = '$5', b = '$6';\n";
    expect(prepareMarkdown(text)).toBe(text);
  });
});

describe("stability", () => {
  test("text without dollars or backslashes is returned as is", () => {
    const text = "Plain **markdown** with a list:\n- one\n- two";
    expect(prepareMarkdown(text)).toBe(text);
  });

  test("preparing twice changes nothing more", () => {
    for (const sample of [
      "costs $5 and $10; also $x^2$ and \\(y\\)",
      "\\[\nx\n\\]\n\n$$ a = b $$",
      "Soon:\n\n$$\n\\frac{a",
      "`$5` and $a$",
    ]) {
      const once = prepareMarkdown(sample);
      expect(prepareMarkdown(once)).toBe(once);
    }
  });
});
