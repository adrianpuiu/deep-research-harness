import { describe, expect, it } from "vitest";
import {
  computeUsage,
  inferStatusFromTool,
  sessionEventToSse,
  truncateForDisplay,
} from "./agent-events.js";

describe("sessionEventToSse", () => {
  it("maps a message_update text_delta to a single text event", () => {
    const events = sessionEventToSse({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "Searching now" },
    });
    expect(events).toEqual([{ type: "text", delta: "Searching now" }]);
  });

  it("maps message_update with non-text assistant events to nothing", () => {
    const events = sessionEventToSse({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", delta: "private reasoning" },
    });
    expect(events).toEqual([]);
  });

  it("maps a top-level tool_execution_start to a non-nested tool event with stringified args", () => {
    const events = sessionEventToSse({
      type: "tool_execution_start",
      toolName: "bash",
      args: { command: "curl -s https://example.com" },
    });
    expect(events).toEqual([
      {
        type: "tool",
        name: "bash",
        args: '{"command":"curl -s https://example.com"}',
        nested: false,
      },
    ]);
  });

  it("maps a nested tool_execution_start (parentToolCallId set) to a nested tool event", () => {
    const events = sessionEventToSse({
      type: "tool_execution_start",
      toolName: "bash",
      args: { command: "curl -s https://example.com/a" },
      parentToolCallId: "call_parent_1",
    });
    expect(events).toEqual([
      {
        type: "tool",
        name: "bash",
        args: '{"command":"curl -s https://example.com/a"}',
        nested: true,
      },
    ]);
  });

  it("omits args when the tool call has none", () => {
    const events = sessionEventToSse({
      type: "tool_execution_start",
      toolName: "bash",
    });
    expect(events).toEqual([{ type: "tool", name: "bash", nested: false }]);
  });

  it("truncates long tool args to 200 display chars, ending with …", () => {
    const events = sessionEventToSse({
      type: "tool_execution_start",
      toolName: "mcp__exa__web_search_exa",
      args: { query: "x".repeat(300) },
      parentToolCallId: "call_parent_1",
    });
    // Raw JSON is `{"query":"` (10) + 300 chars + `"}` (2) = 312 chars.
    // Truncated: first 199 chars + `…` = 200.
    expect(events).toEqual([
      {
        type: "tool",
        name: "mcp__exa__web_search_exa",
        args: '{"query":"' + "x".repeat(189) + "…",
        nested: true,
      },
    ]);
  });

  it("maps tool_execution_end (top-level and nested) to tool_end events", () => {
    expect(sessionEventToSse({ type: "tool_execution_end", toolName: "bash" })).toEqual([
      { type: "tool_end", name: "bash" },
    ]);
    expect(
      sessionEventToSse({
        type: "tool_execution_end",
        toolName: "bash",
        parentToolCallId: "call_parent_1",
      })
    ).toEqual([{ type: "tool_end", name: "bash" }]);
  });

  it("maps other session event types to nothing", () => {
    expect(sessionEventToSse({ type: "agent_start" })).toEqual([]);
    expect(
      sessionEventToSse({
        type: "tool_execution_update",
        toolName: "bash",
        partialResult: "partial",
      })
    ).toEqual([]);
  });
});

describe("inferStatusFromTool", () => {
  it("infers searching for exa MCP tools", () => {
    expect(inferStatusFromTool("mcp__exa__web_search_exa")).toBe("searching");
    expect(inferStatusFromTool("mcp__exa__crawling")).toBe("searching");
  });

  it("infers reading for bash", () => {
    expect(inferStatusFromTool("bash")).toBe("reading");
  });

  it("infers writing for write and edit", () => {
    expect(inferStatusFromTool("write")).toBe("writing");
    expect(inferStatusFromTool("edit")).toBe("writing");
  });

  it("falls back to thinking for unknown tools", () => {
    expect(inferStatusFromTool("grep")).toBe("thinking");
  });
});

describe("computeUsage", () => {
  it("sums token fields across messages and sets modelCalls to the message count", () => {
    const messages = [
      { inputTokens: 1200, outputTokens: 340, cacheReadInputTokens: 8000 },
      { inputTokens: 500, outputTokens: 210 },
      {},
    ];
    expect(computeUsage(messages, 7)).toEqual({
      modelCalls: 3,
      toolCalls: 7,
      inputTokens: 1700,
      outputTokens: 550,
      cacheReadTokens: 8000,
    });
  });

  it("returns all-zero usage for an empty run", () => {
    expect(computeUsage([], 0)).toEqual({
      modelCalls: 0,
      toolCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
    });
  });
});

describe("truncateForDisplay", () => {
  it("JSON-stringifies args for display", () => {
    expect(truncateForDisplay({ query: "cats" })).toBe('{"query":"cats"}');
  });

  it("returns undefined when there are no args", () => {
    expect(truncateForDisplay(undefined)).toBeUndefined();
  });

  it("keeps args that already fit 200 chars untruncated", () => {
    // `{"q":"` (6) + 192 chars + `"}` (2) = exactly 200 chars.
    const args = { q: "x".repeat(192) };
    expect(truncateForDisplay(args)).toBe('{"q":"' + "x".repeat(192) + '"}');
  });
});
