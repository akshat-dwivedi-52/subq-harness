import { describe, expect, spyOn, test } from "bun:test";
import { telemetryBus } from "agent-accelerator";
import { ensureSubq, maxRequests, runLimits, worthLogging } from "./subq";

describe("the limits of one run", () => {
  test("the app's guard rails, with the SDK's own 5-minute request ceiling left alone", () => {
    const limits = runLimits({});
    expect(limits.deadlineMs).toBe(15 * 60_000);
    expect("requestTimeoutMs" in limits).toBe(false);
  });
  test("SUBQ_REQUEST_TIMEOUT_MS raises the request ceiling and keeps the deadline above it", () => {
    const limits = runLimits({ SUBQ_REQUEST_TIMEOUT_MS: String(30 * 60_000) });
    expect(limits.requestTimeoutMs).toBe(30 * 60_000);
    expect(limits.deadlineMs).toBe(60 * 60_000);
  });
  test("nonsense changes nothing, and a huge number is capped at 2 hours", () => {
    for (const bad of ["", "abc", "0", "-5", "999", "1.5", "NaN"])
      expect(runLimits({ SUBQ_REQUEST_TIMEOUT_MS: bad })).toEqual({
        deadlineMs: 15 * 60_000,
      });
    expect(
      runLimits({ SUBQ_REQUEST_TIMEOUT_MS: "999999999999" }).requestTimeoutMs,
    ).toBe(2 * 3_600_000);
  });
});

describe("how many requests may be in flight", () => {
  test("6 unless SUBQ_MAX_REQUESTS says otherwise", () => {
    expect(maxRequests({})).toBe(6);
    expect(maxRequests({ SUBQ_MAX_REQUESTS: "18" })).toBe(18);
    expect(maxRequests({ SUBQ_MAX_REQUESTS: "1" })).toBe(1);
  });
  test("nonsense falls back to 6, and a huge number is capped", () => {
    for (const bad of ["", "abc", "0", "-3", "2.5", "NaN"])
      expect(maxRequests({ SUBQ_MAX_REQUESTS: bad })).toBe(6);
    expect(maxRequests({ SUBQ_MAX_REQUESTS: "5000" })).toBe(64);
  });
});

describe("what the server's log prints of the SDK's telemetry", () => {
  test("warnings and errors are printed, except the stream_buffer_overflow noise; info events never are", () => {
    expect(worthLogging({ level: "warn", code: "tool.call_blocked" })).toBe(
      true,
    );
    expect(worthLogging({ level: "error", code: "agent.failed" })).toBe(true);
    expect(
      worthLogging({ level: "warn", code: "stream_buffer_overflow" }),
    ).toBe(false);
    expect(
      worthLogging({ level: "error", code: "stream_buffer_overflow" }),
    ).toBe(false);
    expect(worthLogging({ level: "info", code: "tool.call_blocked" })).toBe(
      false,
    );
    expect(worthLogging({ code: "no_level" })).toBe(false);
  });

  test("through the real telemetry bus: an overflow prints nothing, any other warning prints its line", () => {
    ensureSubq();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let i = 0; i < 50; i++)
        telemetryBus.emitWarning(
          "stream_buffer_overflow",
          "[Agent Accelerator] stream anomaly: stream_buffer_overflow",
        );
      expect(warn).not.toHaveBeenCalled();
      telemetryBus.emitWarning("something_else", "look at this");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[subq] something_else: look at this");
    } finally {
      warn.mockRestore();
    }
  });
});
