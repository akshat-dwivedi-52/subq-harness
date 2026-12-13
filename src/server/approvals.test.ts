import { describe, expect, test } from "bun:test";
import type { ApprovalInfo, Decision } from "@/lib/approvals";
import { type ApprovalRequest, createApprovals, denyAll } from "./approvals";

const edit = (
  tool = "write_file",
  title = "Create a.txt",
): ApprovalRequest => ({
  tool,
  kind: "edit",
  title,
});
const del: ApprovalRequest = {
  tool: "delete_path",
  kind: "delete",
  title: "Delete a.txt",
};

// An approvals handle whose questions are collected, so a test can answer them when it likes.
function harness(mode: "manual" | "accept-edits" = "manual") {
  const approvals = createApprovals(mode);
  const asked: ApprovalInfo[] = [];
  const done: Array<[string, Decision]> = [];
  approvals.listen({
    onAsk: (a) => asked.push(a),
    onDone: (id, d) => done.push([id, d]),
  });
  return { approvals, asked, done };
}
const tick = () => Bun.sleep(5);

describe("manual mode", () => {
  test("every change asks, and goes ahead on yes and not on no", async () => {
    const { approvals, asked } = harness();
    const yes = approvals.gate.check(edit());
    await tick();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      tool: "write_file",
      kind: "edit",
      title: "Create a.txt",
    });
    expect(approvals.answer(asked[0]?.id ?? "", "yes")).toBe(true);
    expect(await yes).toBe(true);
    const no = approvals.gate.check(edit());
    await tick();
    approvals.answer(asked[1]?.id ?? "", "no");
    expect(await no).toBe(false);
  });

  test("a question carries the call it is about, and an unknown or already answered id is not accepted", async () => {
    const { approvals, asked, done } = harness();
    const p = approvals.gate.check({ ...edit(), callId: "call-9", by: "subq" });
    await tick();
    expect(asked[0]).toMatchObject({ callId: "call-9", by: "subq" });
    const id = asked[0]?.id ?? "";
    expect(approvals.answer(id, "yes")).toBe(true);
    expect(approvals.answer(id, "no")).toBe(false);
    expect(approvals.answer("ap-nope", "yes")).toBe(false);
    await p;
    expect(done).toEqual([[id, "yes"]]);
    expect(approvals.pending()).toEqual([]);
  });
});

describe("accept-edits mode", () => {
  test("edits go ahead without a question; a delete and a command still ask", async () => {
    const { approvals, asked } = harness("accept-edits");
    expect(await approvals.gate.check(edit())).toBe(true);
    expect(asked).toHaveLength(0);
    const d = approvals.gate.check(del);
    const c = approvals.gate.check({
      tool: "bash",
      kind: "command",
      title: "Run",
    });
    await tick();
    expect(asked.map((a) => a.kind)).toEqual(["delete"]);
    approvals.answer(asked[0]?.id ?? "", "no");
    expect(await d).toBe(false);
    await tick();
    expect(asked.map((a) => a.kind)).toEqual(["delete", "command"]);
    approvals.answer(asked[1]?.id ?? "", "yes");
    expect(await c).toBe(true);
  });

  test("the mode can change between two calls", async () => {
    const { approvals, asked } = harness();
    approvals.gate.mode = "accept-edits";
    expect(await approvals.gate.check(edit())).toBe(true);
    approvals.gate.mode = "manual";
    const p = approvals.gate.check(edit());
    await tick();
    expect(asked).toHaveLength(1);
    approvals.answer(asked[0]?.id ?? "", "yes");
    await p;
  });
});

describe("always allow", () => {
  test("is remembered per tool for edits: the same tool goes ahead, another tool still asks", async () => {
    const { approvals, asked } = harness();
    const first = approvals.gate.check(edit("write_file"));
    await tick();
    approvals.answer(asked[0]?.id ?? "", "always");
    expect(await first).toBe(true);
    expect(await approvals.gate.check(edit("write_file", "Create b.txt"))).toBe(
      true,
    );
    expect(asked).toHaveLength(1);
    const other = approvals.gate.check(edit("edit_file"));
    await tick();
    expect(asked).toHaveLength(2);
    approvals.answer(asked[1]?.id ?? "", "no");
    expect(await other).toBe(false);
  });

  test("never makes a delete go unasked, even if someone answers always to one", async () => {
    const { approvals, asked } = harness();
    const first = approvals.gate.check(del);
    await tick();
    approvals.answer(asked[0]?.id ?? "", "always");
    expect(await first).toBe(true);
    const second = approvals.gate.check(del);
    await tick();
    expect(asked).toHaveLength(2);
    approvals.answer(asked[1]?.id ?? "", "yes");
    await second;
  });

  test("never makes a command go unasked, even if someone answers always to one", async () => {
    const { approvals, asked } = harness();
    const cmd: ApprovalRequest = {
      tool: "bash",
      kind: "command",
      title: "Run ls",
    };
    const first = approvals.gate.check(cmd);
    await tick();
    approvals.answer(asked[0]?.id ?? "", "always");
    expect(await first).toBe(true);
    const second = approvals.gate.check(cmd);
    await tick();
    expect(asked).toHaveLength(2);
    approvals.answer(asked[1]?.id ?? "", "yes");
    expect(await second).toBe(true);
  });

  test("a command that offers to be remembered is remembered by its own rule, not by the gate: 'always' calls save, nothing else does", async () => {
    const { approvals, asked } = harness();
    const saved: string[] = [];
    const request = (): ApprovalRequest => ({
      tool: "bash",
      kind: "command",
      title: "Run command",
      detail: "npm test",
      note: "Not run on its own: `npm` is not on the list of commands that run without asking.",
      remember: { label: "npm test", save: () => void saved.push("npm test") },
    });
    // the page is told what would be remembered (a label), never the function
    const first = approvals.gate.check(request());
    await tick();
    expect(asked[0]?.remember).toBe("npm test");
    expect(asked[0]?.note).toMatch(/not on the list/);
    expect(JSON.stringify(asked[0])).not.toContain("save");
    approvals.answer(asked[0]?.id ?? "", "yes");
    expect(await first).toBe(true);
    expect(saved).toEqual([]);
    const second = approvals.gate.check(request());
    await tick();
    approvals.answer(asked[1]?.id ?? "", "no");
    expect(await second).toBe(false);
    expect(saved).toEqual([]);
    const third = approvals.gate.check(request());
    await tick();
    approvals.answer(asked[2]?.id ?? "", "always");
    expect(await third).toBe(true);
    expect(saved).toEqual(["npm test"]);
    // the gate itself still asks the next time: running without a question is the allow-list's doing
    const fourth = approvals.gate.check(request());
    await tick();
    expect(asked).toHaveLength(4);
    approvals.answer(asked[3]?.id ?? "", "yes");
    await fourth;
  });

  test("a command that does not offer to be remembered, and a delete, teach nothing when answered always", async () => {
    const { approvals, asked } = harness();
    const saved: string[] = [];
    const offered = {
      remember: { label: "x", save: () => void saved.push("x") },
    };
    const plain = approvals.gate.check({
      tool: "bash",
      kind: "command",
      title: "Run command",
    });
    await tick();
    approvals.answer(asked[0]?.id ?? "", "always");
    await plain;
    const del2 = approvals.gate.check({ ...del, ...offered });
    await tick();
    approvals.answer(asked[1]?.id ?? "", "always");
    await del2;
    expect(saved).toEqual([]);
  });
});

describe("one question at a time", () => {
  test("a second question is announced only after the first is answered", async () => {
    const { approvals, asked } = harness();
    const a = approvals.gate.check(edit("write_file", "A"));
    const b = approvals.gate.check(edit("edit_file", "B"));
    await tick();
    expect(asked.map((x) => x.title)).toEqual(["A"]);
    approvals.answer(asked[0]?.id ?? "", "yes");
    await a;
    await tick();
    expect(asked.map((x) => x.title)).toEqual(["A", "B"]);
    approvals.answer(asked[1]?.id ?? "", "yes");
    expect(await b).toBe(true);
  });
});

describe("a run that is stopped", () => {
  test("declines the question that is open, and the ones waiting behind it", async () => {
    const { approvals, asked } = harness();
    const a = approvals.gate.check(edit("write_file", "A"));
    const b = approvals.gate.check(edit("edit_file", "B"));
    await tick();
    approvals.declineAll();
    expect(await a).toBe(false);
    await tick();
    // the second one was asked next and declined with it, or never asked: either way it is not allowed
    approvals.declineAll();
    expect(await b).toBe(false);
    expect(approvals.pending()).toEqual([]);
    expect(asked.length).toBeGreaterThan(0);
  });

  test("an abort signal declines an open question and refuses a new one without asking", async () => {
    const { approvals, asked, done } = harness();
    const controller = new AbortController();
    const open = approvals.gate.check(edit(), controller.signal);
    await tick();
    expect(approvals.pending()).toHaveLength(1);
    controller.abort();
    expect(await open).toBe(false);
    expect(done.map(([, d]) => d)).toEqual(["no"]);
    const late = await approvals.gate.check(edit(), controller.signal);
    expect(late).toBe(false);
    expect(asked).toHaveLength(1);
  });
});

describe("denyAll", () => {
  test("allows nothing, whatever the request", async () => {
    expect(await denyAll.check(edit())).toBe(false);
    expect(await denyAll.check(del)).toBe(false);
  });
});
