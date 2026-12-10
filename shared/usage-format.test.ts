import { describe, expect, it } from "vitest";
import type { UsageReport } from "./sse-events.js";
import { formatTokenCount, formatUsageLine } from "./usage-format.js";

describe("formatTokenCount", () => {
  it("keeps sub-thousand counts as plain integers", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(10)).toBe("10");
    expect(formatTokenCount(999)).toBe("999");
  });

  it("compacts thousands to one decimal, dropping a trailing .0", () => {
    expect(formatTokenCount(1000)).toBe("1k");
    expect(formatTokenCount(1500)).toBe("1.5k");
    expect(formatTokenCount(40066)).toBe("40.1k");
    expect(formatTokenCount(285440)).toBe("285.4k");
  });

  it("compacts millions", () => {
    expect(formatTokenCount(1_000_000)).toBe("1M");
    expect(formatTokenCount(1_234_567)).toBe("1.23M");
  });
});

describe("formatUsageLine", () => {
  it("renders the E2E run's usage as one compact line", () => {
    const usage: UsageReport = {
      modelCalls: 12,
      toolCalls: 30,
      inputTokens: 40066,
      outputTokens: 15329,
      cacheReadTokens: 285440,
    };
    expect(formatUsageLine(usage)).toBe(
      "Run finished · 12 model calls · 30 tool calls · 40.1k in · 15.3k out · 285.4k cache-read tokens",
    );
  });

  it("uses the singular for one call and plain integers below a thousand tokens", () => {
    const usage: UsageReport = {
      modelCalls: 1,
      toolCalls: 1,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
    };
    expect(formatUsageLine(usage)).toBe(
      "Run finished · 1 model call · 1 tool call · 10 in · 5 out · 0 cache-read tokens",
    );
  });

  it("renders an all-zero run without special cases", () => {
    expect(
      formatUsageLine({
        modelCalls: 0,
        toolCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
      }),
    ).toBe("Run finished · 0 model calls · 0 tool calls · 0 in · 0 out · 0 cache-read tokens");
  });
});
