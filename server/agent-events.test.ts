import { describe, expect, it } from "vitest";
import { MAX_TOOL_SUMMARY } from "../shared/tool-display.js";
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
        summary: "curl -s https://example.com",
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
        summary: "curl -s https://example.com/a",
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
        // The summary is derived from the PARSED args, before truncation, so
        // it is whole (capped at its own, longer limit) while args is cut.
        summary: "x".repeat(MAX_TOOL_SUMMARY - 1) + "…",
        nested: true,
      },
    ]);
  });

  it("carries a summary the client can show without parsing (or when parsing) the truncated args", () => {
    // The E2E shape: the query is followed by a long `objective`, so the args
    // JSON is cut mid-string — unparseable on the client — even though the
    // query itself is well under the summary cap.
    const query = "article explaining the difference between an agent harness and an agent loop in LLM agents";
    const events = sessionEventToSse({
      type: "tool_execution_start",
      toolName: "mcp__exa__web_search_exa",
      args: {
        query,
        objective:
          "Find pages that explicitly compare or distinguish 'agent harness' vs 'agent loop' for LLM agents; prefer primary sources",
        numResults: 6,
      },
      parentToolCallId: "call_parent_1",
    });
    const [tool] = events;
    if (tool?.type !== "tool") throw new Error("expected a tool event");
    expect(tool.args?.endsWith("…")).toBe(true);
    expect(() => JSON.parse(tool.args ?? "")).toThrow();
    expect(events).toEqual([
      expect.objectContaining({
        type: "tool",
        name: "mcp__exa__web_search_exa",
        summary: query,
        nested: true,
      }),
    ]);
  });

  it("a fetch's summary is the host of its first URL", () => {
    const events = sessionEventToSse({
      type: "tool_execution_start",
      toolName: "mcp__exa__web_fetch_exa",
      args: {
        urls: [
          "https://www.rahuldhar.me/p/harness-engineering-vs-loop-engineering",
          "https://www.langchain.com/blog/the-anatomy-of-an-agent-harness",
        ],
        maxCharacters: 20000,
      },
      parentToolCallId: "call_parent_1",
    });
    expect(events[0]).toEqual(
      expect.objectContaining({ type: "tool", name: "mcp__exa__web_fetch_exa", summary: "www.rahuldhar.me" }),
    );
  });

  it("omits summary when nothing in the args names the call", () => {
    expect(
      sessionEventToSse({
        type: "tool_execution_start",
        toolName: "codemode",
        args: { code: "return await api({ query: 'x' })" },
      }),
    ).toEqual([
      {
        type: "tool",
        name: "codemode",
        args: '{"code":"return await api({ query: \'x\' })"}',
        nested: false,
      },
    ]);
  });

  it("carries toolCallId on tool and tool_end so the client can pair them", () => {
    expect(
      sessionEventToSse({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "ls" } }),
    ).toEqual([
      { type: "tool", name: "bash", args: '{"command":"ls"}', summary: "ls", toolCallId: "call_1", nested: false },
    ]);
    expect(sessionEventToSse({ type: "tool_execution_end", toolCallId: "call_1", toolName: "bash" })).toEqual([
      { type: "tool_end", name: "bash", toolCallId: "call_1" },
    ]);
  });

  it("marks a failed tool call on its tool_end event", () => {
    expect(
      sessionEventToSse({ type: "tool_execution_end", toolCallId: "call_1", toolName: "bash", isError: true }),
    ).toEqual([{ type: "tool_end", name: "bash", toolCallId: "call_1", isError: true }]);
    // A successful call carries no isError field at all (not `false`).
    expect(
      sessionEventToSse({ type: "tool_execution_end", toolCallId: "call_2", toolName: "bash", isError: false }),
    ).toEqual([{ type: "tool_end", name: "bash", toolCallId: "call_2" }]);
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
  it("infers searching for search-style exa MCP tools", () => {
    expect(inferStatusFromTool("mcp__exa__web_search_exa")).toBe("searching");
    expect(inferStatusFromTool("mcp__exa__get_code_contexts_exa")).toBe("searching");
  });

  it("infers reading for the exa tools that fetch or crawl pages (not searching)", () => {
    expect(inferStatusFromTool("mcp__exa__web_fetch_exa")).toBe("reading");
    expect(inferStatusFromTool("mcp__exa__crawling")).toBe("reading");
    expect(inferStatusFromTool("mcp__exa__get_contents")).toBe("reading");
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
