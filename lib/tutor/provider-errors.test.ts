import { afterEach, describe, expect, it, vi } from "vitest";
import { logProviderFailure, providerFailureDetails } from "@/lib/tutor/provider-errors";

describe("provider failure diagnostics", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("captures safe OpenAI status, model and request metadata without logging its message", () => {
    vi.stubEnv("OPENAI_MODEL", "gpt-5-mini");
    const error = Object.assign(new Error("private student response text"), {
      status: 429,
      code: "insufficient_quota",
      type: "rate_limit_error",
      requestID: "req_123abc",
    });

    expect(providerFailureDetails("openai", error)).toEqual({
      provider: "openai",
      model: "gpt-5-mini",
      errorType: "Error",
      status: 429,
      code: "insufficient_quota",
      type: "rate_limit_error",
      requestId: "req_123abc",
    });
    expect(JSON.stringify(providerFailureDetails("openai", error))).not.toContain("private student");
  });

  it("omits arbitrary text and malformed diagnostic fields", () => {
    const error = Object.assign(new Error("student data"), {
      status: 999,
      code: "private student data",
      type: "bad type\nwith newline",
      request_id: "not a safe id",
    });
    expect(providerFailureDetails("claude", error)).toEqual({ provider: "claude", errorType: "Error" });
  });

  it("writes only the safe provider projection", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logProviderFailure("Tutor fallback", "openai", new Error("learner's private answer"));
    expect(spy).toHaveBeenCalledWith("Tutor fallback", expect.objectContaining({ provider: "openai" }));
    expect(JSON.stringify(spy.mock.calls)).not.toContain("learner's private answer");
    spy.mockRestore();
  });

  it("logs only allow-listed schema field names and issue codes", () => {
    const error = Object.assign(new Error("private response"), { issues: [
      { path: ["misconceptionKey"], code: "custom", message: "private response" },
      { path: ["private student answer"], code: "custom", input: "private response" },
    ] });
    const details = providerFailureDetails("openai", error);
    expect(details.validationIssues).toEqual([{ field: "misconceptionKey", code: "custom" }]);
    expect(JSON.stringify(details)).not.toContain("private");
  });
});
