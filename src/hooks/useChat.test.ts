// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SseEvent, UsageReport } from "../../shared/sse-events.js";
import { describeTool, useChat } from "./useChat";

// jsdom ships no ResizeObserver; the message scroller constructs one when a
// chat view mounts, so stub the observer (no-op) for the test DOM. Hook-only
// tests do not mount it, but the stub keeps this file following the shared
// client-test pattern (see src/App.test.tsx).
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}

// RTL auto-cleanup only runs when a global afterEach exists; this project has
// vitest globals off, so clean up explicitly.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const encoder = new TextEncoder();

const usage: UsageReport = {
  modelCalls: 2,
  toolCalls: 1,
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
};

/** The transcript row `done` appends for the `usage` fixture above. */
const USAGE_ROW = {
  id: expect.any(String),
  role: "marker",
  kind: "usage",
  text: "Run finished · 2 model calls · 1 tool call · 10 in · 5 out · 0 cache-read tokens",
} as const;

/** A fetch Response whose body streams the events as `data: <json>` frames. */
function sseStream(events: SseEvent[]): Response {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/** A fetch Response whose body ends only when `end()` is called. */
function pendingStream(): { response: Response; end: () => void } {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    end: () => controller.close(),
  };
}

/** A plain JSON fetch Response (the /api/steer reply shape). */
function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("useChat", () => {
  it("starts idle with an empty transcript and no usage", () => {
    const { result } = renderHook(() => useChat());

    expect(result.current.messages).toEqual([]);
    expect(result.current.status).toBe("idle");
    expect(result.current.usage).toBeNull();
    expect(result.current.streaming).toBe(false);
    expect(result.current.memoryFiles).toEqual([]);
  });

  it("send while idle POSTs /api/chat, streams text deltas into one assistant item, and done sets usage + not streaming", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () =>
      sseStream([
        { type: "status", state: "thinking" },
        { type: "text", delta: "Hello " },
        { type: "text", delta: "world" },
        { type: "done", usage },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("What is pi?");
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "What is pi?" }),
      },
    ]);

    // The user item, a single assistant item with the appended deltas, and
    // the usage row `done` appends.
    expect(result.current.messages).toEqual([
      { id: expect.any(String), role: "user", text: "What is pi?" },
      { id: expect.any(String), role: "assistant", text: "Hello world" },
      USAGE_ROW,
    ]);
    expect(result.current.status).toBe("thinking");
    expect(result.current.usage).toEqual(usage);
    expect(result.current.streaming).toBe(false);
  });

  it("done appends a usage row to the transcript, once per run, after the run's last message", async () => {
    const fetchMock = vi.fn(async () =>
      sseStream([
        { type: "status", state: "thinking" },
        { type: "tool", name: "mcp__exa__web_search_exa", args: '{"query":"pi sdk"}', nested: false },
        { type: "text", delta: "answer" },
        { type: "done", usage },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("first question");
    });
    await act(async () => {
      await result.current.send("second question");
    });

    // One usage row per finished run, each the transcript's last row of its run.
    expect(result.current.messages.filter((item) => item.kind === "usage")).toEqual([
      USAGE_ROW,
      USAGE_ROW,
    ]);
    expect(result.current.messages.at(-1)).toEqual(USAGE_ROW);
    expect(result.current.messages.at(-2)).toEqual(
      expect.objectContaining({ role: "assistant", text: "answer" })
    );
    // The formatted row carries the same numbers the state keeps.
    expect(result.current.usage).toEqual(usage);
    expect(USAGE_ROW.text).toBe(
      "Run finished · 2 model calls · 1 tool call · 10 in · 5 out · 0 cache-read tokens"
    );
  });

  it("renders one row per tool call: tool_end updates the open row in place instead of appending a twin", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseStream([
          { type: "tool", name: "mcp__exa__web_search_exa", args: '{"query":"pi sdk"}', summary: "pi sdk", nested: false },
          { type: "tool", name: "bash", args: '{"command":"ls"}', summary: "ls", nested: true },
          // Same order the SDK emits in a batch: both calls open, then both end.
          { type: "tool_end", name: "bash" },
          { type: "tool_end", name: "mcp__exa__web_search_exa" },
          { type: "error", message: "boom" },
          { type: "memory", file: "projects/p/plan.md" },
          { type: "done", usage },
        ]),
      ),
    );

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("go");
    });

    // Two calls → two rows (the E2E run used to render 60 markers for 30
    // calls), each closed with a ✓; the error is its own kind of marker.
    expect(result.current.messages).toEqual([
      { id: expect.any(String), role: "user", text: "go" },
      {
        id: expect.any(String),
        role: "marker",
        kind: "tool",
        text: "Searching: 'pi sdk' ✓",
        closed: "ok",
        toolName: "mcp__exa__web_search_exa",
      },
      {
        id: expect.any(String),
        role: "marker",
        kind: "tool",
        text: "Running: bash · ls ✓",
        closed: "ok",
        toolName: "bash",
      },
      { id: expect.any(String), role: "marker", kind: "error", text: "boom" },
      USAGE_ROW,
    ]);
    expect(result.current.memoryFiles).toEqual(["projects/p/plan.md"]);
  });

  it("pairs tool_end by toolCallId when parallel calls share a tool name", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseStream([
          {
            type: "tool",
            name: "mcp__exa__web_search_exa",
            summary: "first query",
            toolCallId: "call_1",
            nested: true,
          },
          {
            type: "tool",
            name: "mcp__exa__web_search_exa",
            summary: "second query",
            toolCallId: "call_2",
            nested: true,
          },
          // Parallel calls end in completion order, not start order.
          { type: "tool_end", name: "mcp__exa__web_search_exa", toolCallId: "call_2" },
          { type: "done", usage },
        ]),
      ),
    );

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("go");
    });

    const rows = result.current.messages.filter((item) => item.kind === "tool");
    // The row that ended is the SECOND call's — its ✓ landed on its own query.
    // The ✓ landed on the second call's row — by id, not by tool name.
    expect(rows.map((row) => row.text)).toEqual([
      "Searching: 'first query'",
      "Searching: 'second query' ✓",
    ]);
    // The first call never ended: `done` closed its row without a ✓.
    expect(rows[0]).toEqual(expect.objectContaining({ closed: "interrupted" }));
  });

  it("a tool_end with no open row to end adds nothing (no orphan marker)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseStream([
          { type: "tool_end", name: "bash" },
          { type: "tool", name: "bash", args: '{"command":"ls"}', summary: "ls", nested: false },
          { type: "tool_end", name: "bash" },
          { type: "tool_end", name: "bash" },
          { type: "done", usage },
        ]),
      ),
    );

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("go");
    });

    // Before the call: ignored. After it closed: a repeated end is ignored too
    // (the row is not appended to, nor given a second ✓).
    expect(result.current.messages.filter((item) => item.kind === "tool")).toEqual([
      expect.objectContaining({ text: "Running: bash · ls ✓", closed: "ok" }),
    ]);
  });

  it("a failed tool call closes with ✗ and is flagged, so errors never read as progress", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseStream([
          { type: "tool", name: "mcp__exa__web_fetch_exa", summary: "example.com", nested: true },
          { type: "tool_end", name: "mcp__exa__web_fetch_exa", isError: true },
          { type: "done", usage },
        ]),
      ),
    );

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("go");
    });

    expect(result.current.messages.filter((item) => item.kind === "tool")).toEqual([
      expect.objectContaining({ text: "Reading: example.com ✗", closed: "failed" }),
    ]);
  });

  it("done closes tool rows still open (an aborted run) without awarding them a ✓", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseStream([
          { type: "tool", name: "mcp__exa__web_search_exa", summary: "pi sdk", nested: false },
          { type: "done", usage },
        ]),
      ),
    );

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("go");
    });

    // The row is no longer "in flight", but it never finished: no ✓.
    expect(result.current.messages.filter((item) => item.kind === "tool")).toEqual([
      expect.objectContaining({ text: "Searching: 'pi sdk'", closed: "interrupted" }),
    ]);
  });

  it("prefers the server's summary, so a truncated (unparseable) args blob loses nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseStream([
          // The E2E shape: args cut mid-string right after the query.
          {
            type: "tool",
            name: "mcp__exa__web_search_exa",
            args: '{"query":"article explaining the difference between an agent harness and an agent loop in LLM agents","objective":"Find pages that explicitly compare or distingu…',
            summary: "article explaining the difference between an agent harness and an agent loop in LLM agents",
            nested: true,
          },
          {
            type: "tool",
            name: "mcp__exa__web_fetch_exa",
            args: '{"urls":["https://www.langchain.com/blog/the-anatomy-of-an-agent-harness","https://code.claude.com/docs/en/agent-sdk/agent-loop"],"maxCharacters":200…',
            summary: "www.langchain.com",
            nested: true,
          },
          { type: "done", usage },
        ]),
      ),
    );

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("go");
    });

    expect(result.current.messages.filter((item) => item.kind === "tool").map((row) => row.text)).toEqual([
      "Searching: 'article explaining the difference between an agent harness and an agent loop in LLM agents'",
      "Reading: www.langchain.com",
    ]);
  });

  it("send while streaming POSTs /api/steer instead of /api/chat", async () => {
    const stream = pendingStream();
    const fetchMock = vi
      .fn<(input: string, init?: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () => stream.response)
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    let first!: Promise<void>;
    act(() => {
      // Not awaited: the run stays open, so the hook is streaming.
      first = result.current.send("Research topic X");
    });
    await act(async () => {
      await result.current.send("go deeper on Y");
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/chat");
    expect(fetchMock.mock.calls[1]).toEqual([
      "/api/steer",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "go deeper on Y" }),
      },
    ]);

    // Both sends land in the transcript; the first run is still streaming.
    expect(
      result.current.messages.filter((item) => item.role === "user").map((item) => item.text)
    ).toEqual(["Research topic X", "go deeper on Y"]);
    expect(result.current.streaming).toBe(true);

    stream.end();
    await act(async () => {
      await first;
    });
  });

  it("a steer rejection (409 no active run) surfaces as an error marker, not a crash", async () => {
    const stream = pendingStream();
    const fetchMock = vi
      .fn<(input: string, init?: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () => stream.response)
      .mockImplementationOnce(async () =>
        jsonResponse({ ok: false, error: "no active run" }, 409),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    let first!: Promise<void>;
    act(() => {
      first = result.current.send("Research topic X");
    });
    await act(async () => {
      await result.current.send("go deeper on Y");
    });

    expect(result.current.messages).toContainEqual(
      expect.objectContaining({ role: "marker", kind: "error", text: "no active run" })
    );
    // The failed steer unwedges the input for a fresh chat send.
    expect(result.current.streaming).toBe(false);

    stream.end();
    await act(async () => {
      await first;
    });
  });

  it("a send after a steer 409 routes back to /api/chat (routing agrees with the reported state)", async () => {
    const stream = pendingStream();
    const fetchMock = vi
      .fn<(input: string, init?: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () => stream.response)
      .mockImplementationOnce(async () =>
        jsonResponse({ ok: false, error: "no active run" }, 409),
      )
      .mockImplementationOnce(async () =>
        sseStream([
          { type: "text", delta: "Fresh answer" },
          { type: "done", usage },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    let first!: Promise<void>;
    act(() => {
      // Not awaited: the run stays open, so the hook is streaming.
      first = result.current.send("Research topic X");
    });
    await act(async () => {
      await result.current.send("go deeper on Y"); // 409: run gone server-side
    });

    // The hook reports streaming === false, so this send must start a fresh
    // chat run, not collect another 409 against the dead run.
    await act(async () => {
      await result.current.send("A new question");
    });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/chat",
      "/api/steer",
      "/api/chat",
    ]);
    expect(fetchMock.mock.calls[2]).toEqual([
      "/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "A new question" }),
      },
    ]);
    // The fresh run completed: done cleared the streaming flag.
    expect(result.current.streaming).toBe(false);

    stream.end();
    await act(async () => {
      await first;
    });
  });

  it("a steer network failure appends a marker without ending the run", async () => {
    const stream = pendingStream();
    const fetchMock = vi
      .fn<(input: string, init?: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () => stream.response)
      .mockImplementationOnce(async () => {
        throw new Error("network down");
      })
      .mockImplementationOnce(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    let first!: Promise<void>;
    act(() => {
      first = result.current.send("Research topic X");
    });
    await act(async () => {
      await result.current.send("go deeper on Y"); // steer POST fails client-side
    });

    // The steer POST failed, but the run is still live server-side: the
    // failure surfaces as a marker and the hook keeps streaming.
    expect(result.current.messages).toContainEqual(
      expect.objectContaining({ role: "marker", kind: "error", text: "network down" })
    );
    expect(result.current.streaming).toBe(true);

    // Still streaming: the next send routes to /api/steer again.
    await act(async () => {
      await result.current.send("try steering again");
    });
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/chat",
      "/api/steer",
      "/api/steer",
    ]);

    stream.end();
    await act(async () => {
      await first;
    });
    // The open run's stream ended without done: the guard unwedges it.
    expect(result.current.streaming).toBe(false);
  });

  it("a stream that ends without done clears the streaming flag with an error marker", async () => {
    const stream = pendingStream();
    vi.stubGlobal("fetch", vi.fn(async () => stream.response));

    const { result } = renderHook(() => useChat());
    await act(async () => {
      const send = result.current.send("question");
      stream.end();
      await send;
    });

    expect(result.current.streaming).toBe(false);
    expect(result.current.messages).toContainEqual(
      expect.objectContaining({
        role: "marker",
        kind: "error",
        text: "stream ended without a done event",
      })
    );
  });

  it("clear() resets the state to initial, and a later send starts a fresh run", async () => {
    const fetchMock = vi.fn(async () =>
      sseStream([
        { type: "status", state: "thinking" },
        { type: "text", delta: "answer" },
        { type: "memory", file: "projects/p/plan.md" },
        { type: "done", usage },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send("question");
    });

    // A settled run leaves a full state behind.
    expect(result.current.messages.length).toBeGreaterThan(0);
    expect(result.current.status).toBe("thinking");
    expect(result.current.usage).toEqual(usage);
    expect(result.current.memoryFiles).toEqual(["projects/p/plan.md"]);

    act(() => {
      result.current.clear();
    });

    expect(result.current.messages).toEqual([]);
    expect(result.current.status).toBe("idle");
    expect(result.current.usage).toBeNull();
    expect(result.current.streaming).toBe(false);
    expect(result.current.memoryFiles).toEqual([]);

    // Routing after clear starts a fresh chat run (never a steer).
    await act(async () => {
      await result.current.send("next question");
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/chat",
      expect.objectContaining({
        body: JSON.stringify({ message: "next question" }),
      }),
    );
  });
});

describe("describeTool", () => {
  it("names a search with its query and a fetch with its source host", () => {
    expect(describeTool("mcp__exa__web_search_exa", '{"query":"pi sdk"}')).toBe("Searching: 'pi sdk'");
    expect(describeTool("mcp__exa__web_fetch_exa", '{"urls":["https://example.com/a"]}')).toBe(
      "Reading: example.com",
    );
    expect(describeTool("mcp__exa__crawling", '{"url":"https://x.dev/a"}')).toBe("Reading: x.dev");
  });

  it("prefers the server summary over the args (which may be truncated)", () => {
    const truncated = '{"urls":["https://www.langchain.com/blog/the-anatomy-of-an-agent-harness",…';
    expect(describeTool("mcp__exa__web_fetch_exa", truncated, "www.langchain.com")).toBe(
      "Reading: www.langchain.com",
    );
    expect(describeTool("mcp__exa__web_search_exa", truncated, "pi sdk")).toBe("Searching: 'pi sdk'");
  });

  it("other tools name the tool and, when known, what it acts on", () => {
    expect(describeTool("bash", '{"command":"ls"}')).toBe("Running: bash · ls");
    expect(describeTool("bash")).toBe("Running: bash");
    expect(describeTool("read", '{"path":"brain/brain.md"}')).toBe("Running: read · brain/brain.md");
    expect(describeTool("codemode", '{"code":"return 1"}')).toBe("Running: codemode");
  });

  it("exa tools fall back to the bare verb when the args carry nothing to show", () => {
    expect(describeTool("mcp__exa__web_search_exa", "not json")).toBe("Searching");
    expect(describeTool("mcp__exa__web_search_exa")).toBe("Searching");
    expect(describeTool("mcp__exa__web_search_exa", '{"numResults":6}')).toBe("Searching");
    // A fetch is a read even without a source: never "Searching".
    expect(describeTool("mcp__exa__web_fetch_exa", "not json")).toBe("Reading");
    expect(describeTool("mcp__exa__crawling")).toBe("Reading");
  });
});
