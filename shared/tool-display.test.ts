import { describe, expect, it } from "vitest";
import { MAX_TOOL_SUMMARY, isFetchTool, summarizeToolArgs } from "./tool-display.js";

describe("isFetchTool", () => {
  it("is true for the exa tools that fetch or crawl pages", () => {
    expect(isFetchTool("mcp__exa__web_fetch_exa")).toBe(true);
    expect(isFetchTool("mcp__exa__crawling")).toBe(true);
    expect(isFetchTool("mcp__exa__get_contents")).toBe(true);
  });

  it("is false for search-style exa tools", () => {
    expect(isFetchTool("mcp__exa__web_search_exa")).toBe(false);
    expect(isFetchTool("mcp__exa__get_code_contexts_exa")).toBe(false);
    expect(isFetchTool("mcp__exa__linkedin_search")).toBe(false);
  });

  it("is false outside the exa server", () => {
    expect(isFetchTool("bash")).toBe(false);
    expect(isFetchTool("mcp__other__web_fetch")).toBe(false);
  });
});

describe("summarizeToolArgs", () => {
  it("a fetch's summary is the host of its first URL", () => {
    expect(
      summarizeToolArgs({
        urls: [
          "https://www.anthropic.com/research/building-effective-agents",
          "https://code.claude.com/docs/en/agent-sdk/agent-loop",
        ],
        maxCharacters: 20000,
      }),
    ).toBe("www.anthropic.com");
    expect(summarizeToolArgs({ url: "http://example.com:8080/a/b" })).toBe(
      "example.com:8080",
    );
  });

  it("a search's summary is its query", () => {
    expect(
      summarizeToolArgs({
        query: "article explaining the difference between an agent harness and an agent loop in LLM agents",
        numResults: 6,
      }),
    ).toBe("article explaining the difference between an agent harness and an agent loop in LLM agents");
  });

  it("a command's summary is the command, and a file tool's is its path", () => {
    expect(summarizeToolArgs({ command: "ls src" })).toBe("ls src");
    expect(
      summarizeToolArgs({ content: "# Sources\n[1] https://a — A — note", path: "memory/projects/p/sources.md" }),
    ).toBe("memory/projects/p/sources.md");
    expect(summarizeToolArgs({ path: "brain/brain.md" })).toBe("brain/brain.md");
  });

  it("collapses a multi-line command onto one line and caps the length at MAX_TOOL_SUMMARY", () => {
    const summary = summarizeToolArgs({ command: "echo one\necho   two\n" + "x".repeat(400) });
    expect(summary).toBeDefined();
    expect(summary).toHaveLength(MAX_TOOL_SUMMARY);
    expect(summary?.endsWith("…")).toBe(true);
    expect(summary).toMatch(/^echo one echo two x+/);
  });

  it("caps a long query too", () => {
    const summary = summarizeToolArgs({ query: "q".repeat(300) });
    expect(summary).toHaveLength(MAX_TOOL_SUMMARY);
    expect(summary?.endsWith("…")).toBe(true);
  });

  it("returns undefined when nothing in the args names the call", () => {
    expect(summarizeToolArgs({ code: "return await api({ query: 'x' })" })).toBeUndefined();
    expect(summarizeToolArgs(undefined)).toBeUndefined();
    expect(summarizeToolArgs("not an object")).toBeUndefined();
    expect(summarizeToolArgs({ command: "   " })).toBeUndefined();
    expect(summarizeToolArgs({ content: "long text without a path" })).toBeUndefined();
  });
});
