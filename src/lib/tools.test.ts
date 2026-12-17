import { describe, expect, test } from "bun:test";
import type { ToolCallInfo } from "./protocol";
import {
  ARG_STRING_MAX,
  approvalLabel,
  clipArgs,
  clipText,
  describeTool,
  RESULT_MAX,
  resultText,
} from "./tools";

const call = (over: Partial<ToolCallInfo>): ToolCallInfo => ({
  id: "c1",
  name: "t",
  args: {},
  status: "done",
  ...over,
});

describe("describeTool: scheduled_actions", () => {
  const record = JSON.stringify({
    id: "daily-brief-ab12cd",
    name: "Daily brief",
    schedule: { repeatEvery: "01:00:00" },
    nextDeliverAt: "2026-12-12T07:00:00",
  });
  const create = {
    command: "create",
    scheduled_action: { name: "Daily brief" },
  };

  test("the name and icon are the same whatever the state", () => {
    for (const status of ["running", "done", "error", "stopped"] as const) {
      const row = describeTool(
        call({ name: "scheduled_actions", args: create, status }),
      );
      expect(row.name).toBe("Schedule");
      expect(row.icon).toBe("clock");
    }
  });

  test("a finished create gives the action, when it first runs and how often, and links to it", () => {
    expect(
      describeTool(
        call({ name: "scheduled_actions", args: create, result: record }),
      ),
    ).toEqual({
      name: "Schedule",
      icon: "clock",
      query: "Create “Daily brief” · next run Dec 12, 7:00 AM · every day",
      actionId: "daily-brief-ab12cd",
    });
  });

  test("while it runs the line uses the name the model gave and shows no times yet", () => {
    const row = describeTool(
      call({ name: "scheduled_actions", args: create, status: "running" }),
    );
    expect(row.query).toBe("Create “Daily brief”");
  });

  test("a failed create keeps the line, has no link and no times", () => {
    const row = describeTool(
      call({
        name: "scheduled_actions",
        args: create,
        status: "error",
        result: "create has 1 problem",
      }),
    );
    expect(row.query).toBe("Create “Daily brief”");
    expect(row.actionId).toBeUndefined();
  });

  test("weekly and multi-unit gaps read as words; a one-shot has no repeat", () => {
    const withGap = (gap: string) =>
      describeTool(
        call({
          name: "scheduled_actions",
          args: create,
          result: JSON.stringify({
            id: "x-abc123",
            name: "X",
            nextDeliverAt: "2026-12-12T07:00:00",
            schedule: { repeatEvery: gap },
          }),
        }),
      ).query;
    expect(withGap("07:00:00")).toContain("every 7 days");
    expect(withGap("00:12:00")).toContain("every 12 hours");
    expect(withGap("01:02:00")).toContain("every 1 day 2 hours");
    const once = describeTool(
      call({
        name: "scheduled_actions",
        args: create,
        result: JSON.stringify({
          id: "x-abc123",
          name: "X",
          nextDeliverAt: "2026-12-12T07:00:00",
        }),
      }),
    );
    expect(once.query).toBe("Create “X” · next run Dec 12, 7:00 AM");
  });

  test("list, delete, run_now and skip have their own words; delete has no link", () => {
    const row = (args: Record<string, unknown>, result?: string) =>
      describeTool(
        call({
          name: "scheduled_actions",
          args,
          ...(result ? { result } : {}),
        }),
      );
    expect(row({ command: "list" }).query).toBe("List actions");
    expect(
      row({ command: "delete", id: "daily-brief-ab12cd" }, record),
    ).toMatchObject({ query: "Delete “Daily brief”" });
    expect(
      row({ command: "delete", id: "daily-brief-ab12cd" }, record).actionId,
    ).toBeUndefined();
    expect(
      row({ command: "run_now", id: "daily-brief-ab12cd" }, record).query,
    ).toMatch(/^Run now “Daily brief”/);
    expect(
      row({ command: "skip", id: "daily-brief-ab12cd" }, record).query,
    ).toMatch(/^Skip “Daily brief”/);
  });

  test("a result that was cut (not valid JSON) still gives a line from the arguments", () => {
    const row = describeTool(
      call({
        name: "scheduled_actions",
        args: { command: "update", id: "daily-brief-ab12cd" },
        result:
          '{"id":"daily-brief-ab12cd","name":"Dai\n… (900 more characters not shown)',
      }),
    );
    expect(row.query).toBe("Update daily-brief-ab12cd");
    expect(row.actionId).toBe("daily-brief-ab12cd");
  });
});

describe("describeTool: the research call", () => {
  const brief = {
    task: "Compare   Rust and Go for a CLI tool:\nstartup time, binary size, ecosystem. 2024 onward.",
  };

  test("it is 'Deep research' in every state, with the brief on one line", () => {
    for (const status of ["running", "done", "error", "stopped"] as const) {
      expect(
        describeTool(call({ name: "deep-research", args: brief, status })),
      ).toEqual({
        name: "Deep research",
        icon: "research",
        query:
          "Compare Rust and Go for a CLI tool: startup time, binary size, ecosystem. 2024 onward.",
      });
    }
  });

  test("a long brief is cut for the row, and a missing one leaves an empty line", () => {
    expect(
      describeTool(
        call({ name: "deep-research", args: { task: "x".repeat(500) } }),
      ).query,
    ).toHaveLength(200);
    expect(describeTool(call({ name: "deep-research", args: {} })).query).toBe(
      "",
    );
  });
});

describe("describeTool: other tools", () => {
  test("the clock shows the time it returned, once it has", () => {
    expect(
      describeTool(
        call({
          name: "get_datetime",
          result: "Friday, December 11, 2026, 9:41 AM",
        }),
      ),
    ).toEqual({
      name: "Clock",
      icon: "clock",
      query: "Friday, December 11, 2026, 9:41 AM",
    });
    expect(
      describeTool(call({ name: "get_datetime", status: "running" })).query,
    ).toBe("");
    expect(
      describeTool(
        call({ name: "get_datetime", status: "error", result: "boom" }),
      ).query,
    ).toBe("");
  });

  test("web tools get their own names and the globe", () => {
    expect(
      describeTool(
        call({ name: "web_search", args: { query: "rust async runtimes" } }),
      ),
    ).toEqual({
      name: "Web search",
      icon: "globe",
      query: "rust async runtimes",
    });
    expect(
      describeTool(
        call({ name: "web_fetch", args: { url: "https://example.com/a" } }),
      ),
    ).toEqual({
      name: "Fetch page",
      icon: "globe",
      query: "https://example.com/a",
    });
  });

  test("an unknown tool is named as it is, with its most telling argument as the line", () => {
    expect(
      describeTool(call({ name: "lookup_user", args: { id: "u-42" } })),
    ).toEqual({ name: "lookup_user", icon: "tool", query: "u-42" });
    expect(
      describeTool(call({ name: "lookup_user", args: { depth: 3 } })).query,
    ).toBe("");
    expect(
      describeTool(call({ name: "t", args: { query: "  two\nlines  " } }))
        .query,
    ).toBe("two lines");
  });
});

describe("clipping", () => {
  test("text that fits is untouched; longer text is cut with a note that counts what is missing", () => {
    expect(clipText("short", 10)).toBe("short");
    const cut = clipText("x".repeat(25), 10);
    expect(cut.startsWith("x".repeat(10))).toBe(true);
    expect(cut).toContain("15 more characters");
  });

  test("clipArgs cuts long strings at any depth and never changes the original", () => {
    const original = {
      doc: "y".repeat(ARG_STRING_MAX + 500),
      nested: { list: ["z".repeat(ARG_STRING_MAX + 1), "ok"] },
      n: 3,
    };
    const clipped = clipArgs(original) as typeof original;
    expect(clipped.doc.length).toBeLessThan(ARG_STRING_MAX + 80);
    expect(clipped.nested.list[0]?.length).toBeLessThan(ARG_STRING_MAX + 80);
    expect(clipped.nested.list[1]).toBe("ok");
    expect(clipped.n).toBe(3);
    expect(original.doc.length).toBe(ARG_STRING_MAX + 500);
  });

  test("results: strings as they are, objects as indented JSON, undefined as empty, long ones cut", () => {
    expect(resultText("plain")).toBe("plain");
    expect(resultText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(resultText(undefined)).toBe("");
    expect(resultText("q".repeat(RESULT_MAX + 100)).length).toBeLessThan(
      RESULT_MAX + 80,
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(typeof resultText(circular)).toBe("string");
  });
});

describe("the Main Agent's sub agent calls", () => {
  const helper = (
    args: Record<string, unknown>, // a sub agent call
  ) => describeTool(call({ name: "subagents", args }));

  test("starting one says its name and what it was asked", () => {
    const row = helper({
      command: "spawn",
      name: "pricing",
      task: "Find the   price of\nthe Pro plan.",
    });
    expect(row.name).toBe("Sub Agent");
    expect(row.query).toBe("Start “pricing” · Find the price of the Pro plan.");
  });

  test("asking and closing use the helper's name, without the random tail the SDK adds", () => {
    expect(
      helper({
        command: "message",
        id: "pricing-1a2b3c4d",
        task: "Now the free plan.",
      }).query,
    ).toBe("Ask “pricing” · Now the free plan.");
    expect(helper({ command: "close", id: "pricing-1a2b3c4d" }).query).toBe(
      "Close “pricing”",
    );
    // a name that merely ends in hex-looking letters is not cut
    expect(helper({ command: "close", id: "my-helper" }).query).toBe(
      "Close “my-helper”",
    );
  });

  test("listing, and a call with too little to say", () => {
    expect(helper({ command: "list" }).query).toBe("List sub agents");
    expect(helper({ command: "spawn" }).query).toBe("Start");
  });

  test("a long task is cut to one line", () => {
    const row = helper({
      command: "spawn",
      name: "a",
      task: "word ".repeat(80),
    });
    expect(row.query.length).toBeLessThan(170);
    expect(row.query.endsWith("…")).toBe(true);
  });
});

describe("the file tools of a project", () => {
  const row = (name: string, args: Record<string, unknown>) =>
    describeTool(call({ name, args }));

  test("each is a row named for what it does, with the path it touched", () => {
    expect(row("read_file", { path: "src/a.ts" })).toEqual({
      name: "Read file",
      icon: "file",
      query: "src/a.ts",
    });
    expect(row("write_file", { path: "notes.md", content: "x" }).name).toBe(
      "Write file",
    );
    expect(
      row("edit_file", { path: "a.ts", old_string: "x", new_string: "y" })
        .query,
    ).toBe("a.ts");
    expect(row("delete_path", { path: "old" })).toMatchObject({
      name: "Delete",
      query: "old",
    });
  });

  test("a listing, a search and a move say what they are about", () => {
    expect(row("list_files", {}).query).toBe("the project folder");
    expect(row("list_files", { path: "src" }).query).toBe("src");
    expect(
      row("search_files", { pattern: "TODO", path: "src", glob: "*.ts" }).query,
    ).toBe("“TODO” in src (*.ts)");
    expect(row("search_files", { pattern: "TODO" }).query).toBe("“TODO”");
    expect(row("move_path", { from: "a.txt", to: "b/a.txt" })).toMatchObject({
      name: "Move",
      query: "a.txt → b/a.txt",
    });
  });
});

describe("the bash tool", () => {
  test("its row is the command on one line", () => {
    expect(
      describeTool(
        call({ name: "bash", args: { command: "bun test\n  --bail" } }),
      ),
    ).toEqual({
      name: "Run command",
      icon: "terminal",
      query: "bun test --bail",
    });
  });
});

describe("describeTool: run_code", () => {
  test("its row is the first real line of the program, not a comment", () => {
    expect(
      describeTool(
        call({
          name: "run_code",
          args: {
            code: "// look both up\n\n  const hits = await tools.web_search({ query: 'bun' });\nreturn hits;",
          },
        }),
      ),
    ).toEqual({
      name: "Run code",
      icon: "terminal",
      query: "const hits = await tools.web_search({ query: 'bun' });",
    });
  });

  test("a call with no code yet (arguments still arriving) is a row with no query", () => {
    expect(describeTool(call({ name: "run_code", args: {} }))).toEqual({
      name: "Run code",
      icon: "terminal",
      query: "",
    });
  });

  test("a call that reads the computer's files, or starts the session over, says so in its row", () => {
    expect(
      describeTool(
        call({
          name: "run_code",
          args: {
            code: "const files = await Bun.file('x').text()",
            files: true,
          },
        }),
      ).query,
    ).toBe("reads files · const files = await Bun.file('x').text()");
    expect(
      describeTool(call({ name: "run_code", args: { code: "1", reset: true } }))
        .query,
    ).toBe("new session · 1");
    expect(
      describeTool(
        call({
          name: "run_code",
          args: { code: "1", reset: true, files: true },
        }),
      ).query,
    ).toBe("new session · reads files · 1");
    // false is the same as not saying it
    expect(
      describeTool(
        call({ name: "run_code", args: { code: "1", files: false } }),
      ).query,
    ).toBe("1");
  });

  test("the approval button names it", () => {
    expect(approvalLabel("run_code")).toBe("Run code");
  });
});
