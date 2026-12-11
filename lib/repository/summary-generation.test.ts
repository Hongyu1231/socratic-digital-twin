import { describe, expect, it } from "vitest";
import { summaryGenerationStatus } from "@/lib/repository/summary-generation";

describe("summaryGenerationStatus", () => {
  it("does not let stale context pending mask a ready database status", () => {
    expect(summaryGenerationStatus(
      { status: "completed", summary_generation_status: "ready" },
      { summaryGenerationStatus: "pending" },
      { status: "processing" },
    )).toBe("ready");
  });

  it("does not let stale context pending mask a failed database status", () => {
    expect(summaryGenerationStatus(
      { status: "completed", summary_generation_status: "failed" },
      { summaryGenerationStatus: "pending" },
      { status: "processing" },
    )).toBe("failed");
  });

  it("honours terminal queue state when the session column is still pending", () => {
    expect(summaryGenerationStatus(
      { status: "completed", summary_generation_status: "pending" },
      { summaryGenerationStatus: "pending" },
      { status: "completed" },
    )).toBe("ready");
    expect(summaryGenerationStatus(
      { status: "completed", summary_generation_status: "pending" },
      { summaryGenerationStatus: "pending" },
      { status: "failed" },
    )).toBe("failed");
  });

  it("keeps an ordinary queued or processing job pending", () => {
    expect(summaryGenerationStatus(
      { status: "completed", summary_generation_status: "pending" },
      { summaryGenerationStatus: "pending" },
      { status: "processing" },
    )).toBe("pending");
  });

  it("keeps active sessions ready and preserves the legacy context fallback", () => {
    expect(summaryGenerationStatus(
      { status: "active", summary_generation_status: "pending" },
      { summaryGenerationStatus: "pending" },
      { status: "processing" },
    )).toBe("ready");
    expect(summaryGenerationStatus(
      { status: "completed" },
      { summaryGenerationStatus: "ready", summary: { headline: "Saved" } },
      null,
    )).toBe("ready");
    expect(summaryGenerationStatus(
      { status: "completed" },
      { summaryGenerationStatus: "pending" },
      null,
    )).toBe("pending");
  });
});
