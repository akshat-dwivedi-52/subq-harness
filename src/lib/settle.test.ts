import { describe, expect, test } from "bun:test";
import type {
  AssistantMessage,
  ResearchActivity,
  ToolCallInfo,
} from "./protocol";
import { NO_RESULT_NOTE } from "./protocol";
import { settleStopped } from "./settle";

const call = (
  id: string,
  status: ToolCallInfo["status"],
  result?: string,
): ToolCallInfo => ({
  id,
  name: "deep-research",
  args: {},
  status,
  ...(result ? { result } : {}),
});
const step = (
  id: string,
  status: ResearchActivity["status"],
): ResearchActivity => ({
  id,
  kind: "search",
  by: "lead",
  label: id,
  status,
  at: 1,
});
const reply = (
  tools?: ToolCallInfo[],
  research?: ResearchActivity[],
): AssistantMessage => ({
  role: "assistant",
  id: "a1",
  text: "",
  thinking: "",
  status: "stopped",
  ...(tools ? { tools } : {}),
  ...(research ? { research } : {}),
});

describe("settleStopped", () => {
  test("a running call and the running steps under it become stopped; finished ones are left alone", () => {
    const out = settleStopped(
      reply(
        [call("c1", "running"), call("c2", "done", "ok")],
        [step("s1", "running"), step("s2", "done"), step("s3", "error")],
      ),
    );
    expect(out.tools?.map((t) => t.status)).toEqual(["stopped", "done"]);
    expect(out.tools?.[0]?.result).toBe(NO_RESULT_NOTE);
    expect(out.tools?.[1]?.result).toBe("ok");
    expect(out.research?.map((s) => s.status)).toEqual([
      "stopped",
      "done",
      "error",
    ]);
  });

  test("nothing running: the very same arrays come back (no needless change)", () => {
    const r = reply([call("c1", "done", "ok")], [step("s1", "done")]);
    const out = settleStopped(r);
    expect(out.tools).toBe(r.tools);
    expect(out.research).toBe(r.research);
  });

  test("a reply with no tools and no research is fine", () => {
    expect(settleStopped(reply())).toEqual({
      tools: undefined,
      research: undefined,
    });
  });
});
