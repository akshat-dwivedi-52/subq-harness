import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setConfigs } from "agent-accelerator";
import { createAgent, HOME_DIR } from "./subq";
import {
  CUSTOM_PROMPT_FILE,
  customPromptPath,
  readCustomPrompt,
  readSystemPrompt,
  resolveSystemPrompt,
  SYSTEM_PROMPT_FILE,
  SystemPromptError,
  systemPromptPath,
  systemPromptSource,
} from "./system-prompt";

beforeAll(() => setConfigs({ values: { catalog_refresh: "off" } }));

// the byte-order mark some editors put at the start of a file (as a code point: it is invisible when written out)
const BOM = String.fromCharCode(0xfeff);

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "subq-prompt-"));
  file = path.join(dir, SYSTEM_PROMPT_FILE);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("reading the prompt from the file", () => {
  test("the file's text is the prompt: lines, blank lines, indentation and Markdown go through as written", () => {
    const text = [
      "You are a test.",
      "",
      "# A heading is part of the prompt",
      "  - an indented item",
      "```ts",
      "const x = 1;",
      "```",
      "<!-- so is a comment -->",
      "",
      "",
      "Last line.",
    ].join("\n");
    fs.writeFileSync(file, text);
    expect(readSystemPrompt(file)).toBe(text);
  });

  test("only what an editor adds by itself is dropped: a byte-order mark, Windows line breaks and the blank space at the very end", () => {
    fs.writeFileSync(file, `${BOM}First.\r\nSecond.\r\n  Third.  \r\n\r\n\n`);
    expect(readSystemPrompt(file)).toBe("First.\nSecond.\n  Third.");
  });

  test("a leading blank line or indent is the author's and stays", () => {
    fs.writeFileSync(file, "\n  indented start\n");
    expect(readSystemPrompt(file)).toBe("\n  indented start");
  });

  test("a missing file is an error that names the file and says how to fix it", () => {
    expect(() => readSystemPrompt(file)).toThrow(SystemPromptError);
    expect(() => readSystemPrompt(file)).toThrow(file);
    expect(() => readSystemPrompt(file)).toThrow(
      "git checkout SYSTEM-PROMPT.md",
    );
  });

  test("an empty file (or one with only blank lines) is an error, never an empty prompt", () => {
    for (const body of ["", "\n\n  \n"]) {
      fs.writeFileSync(file, body);
      expect(() => readSystemPrompt(file)).toThrow("is empty");
    }
  });

  test("the prompt that ships with the app is where the app looks for it, and can be read", () => {
    expect(path.basename(systemPromptPath())).toBe("SYSTEM-PROMPT.md");
    // next to package.json: the tests (like the server) run from the project folder
    expect(
      fs.existsSync(
        path.join(path.dirname(systemPromptPath()), "package.json"),
      ),
    ).toBe(true);
    expect(readSystemPrompt().length).toBeGreaterThan(0);
  });
});

describe("following the file", () => {
  test("an edit is used on the very next read, with no restart", () => {
    fs.writeFileSync(file, "Version one.\n");
    const source = systemPromptSource(file);
    expect(source.current()).toBe("Version one.");
    fs.writeFileSync(file, "Version two, now longer.\n");
    expect(source.current()).toBe("Version two, now longer.");
    fs.writeFileSync(file, "v3\n");
    expect(source.current()).toBe("v3");
  });

  test("a file that cannot be used at the start is refused right away: an agent never starts without its prompt", () => {
    expect(() => systemPromptSource(file)).toThrow(SystemPromptError);
    fs.writeFileSync(file, "  \n");
    expect(() => systemPromptSource(file)).toThrow("is empty");
  });

  test("a file that turns bad later (deleted, emptied mid-edit) keeps the last good prompt and says so once, then recovers", () => {
    fs.writeFileSync(file, "Good prompt.\n");
    const source = systemPromptSource(file);
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      fs.rmSync(file);
      expect(source.current()).toBe("Good prompt.");
      expect(source.current()).toBe("Good prompt.");
      expect(source.current()).toBe("Good prompt.");
      expect(log).toHaveBeenCalledTimes(1); // not once per read
      expect(String(log.mock.calls[0]?.[0])).toContain(
        "Keeping the last prompt",
      );
      // saved empty halfway through an edit: a different problem, said once too
      fs.writeFileSync(file, "");
      expect(source.current()).toBe("Good prompt.");
      expect(log).toHaveBeenCalledTimes(2);
      // fixed: the new text counts, and a later problem is reported again
      fs.writeFileSync(file, "Fixed prompt.\n");
      expect(source.current()).toBe("Fixed prompt.");
      fs.rmSync(file);
      expect(source.current()).toBe("Fixed prompt.");
      expect(log).toHaveBeenCalledTimes(3);
    } finally {
      log.mockRestore();
    }
  });
});

describe("the agent uses exactly that text", () => {
  // `createAgent` finds the file in the working folder, and the SDK's own prompts in ITS node_modules: a temporary project folder with a link to the real node_modules has both.
  const here = process.cwd();
  afterEach(() => process.chdir(here));
  function inProject(prompt: string): void {
    fs.writeFileSync(file, prompt);
    fs.symlinkSync(
      path.join(here, "node_modules"),
      path.join(dir, "node_modules"),
    );
    process.chdir(dir);
  }

  test("what the file says is what the model is sent as its system prompt, and an edit reaches the same agent on its next run", () => {
    inProject("Prompt A: answer in French.\n");
    const agent = createAgent("test-system-prompt-live");
    try {
      expect(agent.instructions).toBe("Prompt A: answer in French.");
      // `getFullInstructions` is what every run puts in front of the model
      expect(agent.getFullInstructions()).toBe("Prompt A: answer in French.");
      fs.writeFileSync(
        file,
        "Prompt B: answer in Spanish.\n\nTwo paragraphs.\n",
      );
      expect(agent.getFullInstructions()).toBe(
        "Prompt B: answer in Spanish.\n\nTwo paragraphs.",
      );
    } finally {
      agent.close();
    }
  });

  test("the prompt cannot be set on the agent: the file is the one place to change it", () => {
    inProject("Only the file decides.\n");
    const agent = createAgent("test-system-prompt-readonly");
    try {
      expect(() => {
        agent.instructions = "something else";
      }).toThrow("SYSTEM-PROMPT.md");
      expect(agent.instructions).toBe("Only the file decides.");
    } finally {
      agent.close();
    }
  });

  test("an agent is not built at all when the file is missing", () => {
    fs.symlinkSync(
      path.join(here, "node_modules"),
      path.join(dir, "node_modules"),
    );
    process.chdir(dir);
    expect(() => createAgent("test-system-prompt-missing")).toThrow(
      SystemPromptError,
    );
  });
});

describe("the person's own prompt, saved apart from SYSTEM-PROMPT.md", () => {
  let custom: string;
  beforeEach(() => {
    custom = path.join(dir, "harness", CUSTOM_PROMPT_FILE);
  });
  const save = (text: string) => {
    fs.mkdirSync(path.dirname(custom), { recursive: true });
    fs.writeFileSync(custom, text);
  };

  test("it is kept in the data folder under a name of its own, never as SYSTEM-PROMPT.md", () => {
    expect(customPromptPath("/data")).toBe("/data/harness/system-prompt.md");
    expect(CUSTOM_PROMPT_FILE).not.toBe(SYSTEM_PROMPT_FILE);
  });

  test("no file is no custom prompt; a file's text is read as the default's is", () => {
    expect(readCustomPrompt(custom)).toBeNull();
    save("Own words.\r\n\r\n");
    expect(readCustomPrompt(custom)).toBe("Own words.");
  });

  test("a custom file that is there but empty, or cannot be read, is an error that says the default is used", () => {
    save("  \n");
    expect(() => readCustomPrompt(custom)).toThrow("is empty");
    expect(() => readCustomPrompt(custom)).toThrow("default prompt is used");
    fs.rmSync(custom);
    fs.mkdirSync(custom); // a folder where the file should be: EISDIR
    expect(() => readCustomPrompt(custom)).toThrow("cannot be read");
  });

  test("while the custom file exists it is the prompt; without it the default file is", () => {
    fs.writeFileSync(file, "The default.\n");
    expect(resolveSystemPrompt(file, custom)).toEqual({
      text: "The default.",
      custom: false,
    });
    save("Mine.\n");
    expect(resolveSystemPrompt(file, custom)).toEqual({
      text: "Mine.",
      custom: true,
    });
    // the custom prompt does not even need the default file to exist
    fs.rmSync(file);
    expect(resolveSystemPrompt(file, custom).text).toBe("Mine.");
  });

  test("a custom file that went bad does not become an empty prompt and does not break the chat: the default is used, and the result says why", () => {
    fs.writeFileSync(file, "The default.\n");
    save("");
    const now = resolveSystemPrompt(file, custom);
    expect(now.text).toBe("The default.");
    expect(now.custom).toBe(false);
    expect(now.problem).toContain("is empty");
  });

  test("a source follows it on every read: a save, a change, and a reset all count at once, and the default file is never touched", () => {
    fs.writeFileSync(file, "The default.\n");
    const before = fs.readFileSync(file);
    const source = systemPromptSource(file, custom);
    expect(source.current()).toBe("The default.");
    save("Mine, first.\n");
    expect(source.current()).toBe("Mine, first.");
    save("Mine, second.\n");
    expect(source.current()).toBe("Mine, second.");
    // an edit of the default file does not move a chat that uses the person's own
    fs.writeFileSync(file, "The default, edited.\n");
    expect(source.current()).toBe("Mine, second.");
    fs.rmSync(custom);
    expect(source.current()).toBe("The default, edited.");
    fs.writeFileSync(file, before);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  test("a source starts from the custom prompt even when the default file is gone, and still refuses to start with neither", () => {
    save("Only mine.\n");
    expect(systemPromptSource(file, custom).current()).toBe("Only mine.");
    fs.rmSync(custom);
    expect(() => systemPromptSource(file, custom)).toThrow(SystemPromptError);
  });

  test("a custom file that turns bad later is said once (not once per read), the default is used, and it recovers when fixed", () => {
    fs.writeFileSync(file, "The default.\n");
    save("Mine.\n");
    const source = systemPromptSource(file, custom);
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      save("");
      expect(source.current()).toBe("The default.");
      expect(source.current()).toBe("The default.");
      expect(source.current()).toBe("The default.");
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]?.[0])).toContain("is empty");
      save("Mine again.\n");
      expect(source.current()).toBe("Mine again.");
      save("  ");
      expect(source.current()).toBe("The default.");
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });
});

describe("the agent follows the person's own prompt", () => {
  const here = process.cwd();
  const customFile = customPromptPath(HOME_DIR);
  afterEach(() => {
    process.chdir(here);
    // this folder is the whole test run's data folder: leave nothing for the next test file
    fs.rmSync(customFile, { force: true });
  });

  test("a saved prompt is what the model is sent, in an agent that is already open, and a reset brings the default back; SYSTEM-PROMPT.md is never written", () => {
    fs.writeFileSync(file, "The default prompt.\n");
    fs.symlinkSync(
      path.join(here, "node_modules"),
      path.join(dir, "node_modules"),
    );
    process.chdir(dir);
    const before = fs.readFileSync(file);
    const agent = createAgent("test-system-prompt-custom");
    try {
      expect(agent.getFullInstructions()).toBe("The default prompt.");
      fs.mkdirSync(path.dirname(customFile), { recursive: true });
      fs.writeFileSync(customFile, "My own prompt.\n\nSecond paragraph.\n");
      expect(agent.instructions).toBe("My own prompt.\n\nSecond paragraph.");
      expect(agent.getFullInstructions()).toBe(
        "My own prompt.\n\nSecond paragraph.",
      );
      fs.rmSync(customFile);
      expect(agent.getFullInstructions()).toBe("The default prompt.");
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    } finally {
      agent.close();
    }
  });
});
