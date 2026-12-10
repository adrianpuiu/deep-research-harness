// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import App from "./App";
import type { SseEvent, UsageReport } from "../shared/sse-events.js";

// jsdom ships no ResizeObserver; react-resizable-panels constructs one when
// the panel group mounts (and cmdk's CommandList when the palette opens), so
// stub the observer (no-op) for the test DOM.
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}
// jsdom has no scrollIntoView; cmdk scrolls the selected item (and
// ReportPanel scrolls cited rows) in a real browser.
Element.prototype.scrollIntoView = vi.fn();

// RTL auto-cleanup only runs when a global afterEach exists; this project has
// vitest globals off (server tests import from "vitest"), so clean up explicitly.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const usage: UsageReport = {
  modelCalls: 2,
  toolCalls: 1,
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
};

const encoder = new TextEncoder();

/** A fetch Response whose body streams the events as `data: <json>` frames. */
function sseStream(events: SseEvent[]): Response {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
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
    response: new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
    end: () => controller.close(),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A fetch router for the endpoints App touches: the memory index (a queue —
 * each reload gets the next list, the last one repeats), /api/chat (a queue
 * of one-use SSE responses), /api/session/reset, and /api/memory/file (a
 * static file map; anything else 404s).
 */
function appRouter(options: {
  index?: unknown[];
  chat?: Response[];
  files?: Record<string, string>;
  reset?: () => Response;
}) {
  const indexQueue = [...(options.index ?? [[]])];
  const chatQueue = [...(options.chat ?? [])];
  return vi.fn<(input: string | URL, init?: RequestInit) => Promise<Response>>(
    async (input) => {
      const url = String(input);
      if (url === "/api/memory/index") {
        const body = indexQueue.length > 1 ? indexQueue.shift() : indexQueue[0];
        return jsonResponse(body ?? []);
      }
      if (url === "/api/chat") {
        return (
          chatQueue.shift() ?? sseStream([{ type: "done", usage }])
        );
      }
      if (url === "/api/session/reset") {
        return options.reset ? options.reset() : jsonResponse({ ok: true });
      }
      if (url.startsWith("/api/memory/file")) {
        const path = new URL(url, "http://localhost").searchParams.get("path") ?? "";
        const content = options.files?.[path];
        if (content === undefined) return jsonResponse({ error: "not found" }, 404);
        return jsonResponse({ path, content });
      }
      return jsonResponse({ error: "unknown route" }, 404);
    },
  );
}

/** Type a message into the composer and submit it. */
async function sendChat(text: string): Promise<void> {
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: text },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
}

describe("App shell", () => {
  it("renders the header: title plus the three session controls", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Deep Research" })
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "New research" })).toBeDefined();
    expect(screen.getByRole("button", { name: "History" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Reset session" })).toBeDefined();
  });

  it("renders the live chat panel on the left of the report panel empty state", () => {
    render(<App />);

    const chat = screen.getByText("Ask a research question to begin.");
    const report = screen.getByText("Report artifacts appear once research begins.");

    // Layout contract: chat panel comes before the report panel in the DOM.
    expect(chat.compareDocumentPosition(report)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("renders the report panel heading before any research starts", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Report" })
    ).toBeDefined();
  });

  it("renders the chat composer: message input and send button", () => {
    render(<App />);

    expect(screen.getByRole("textbox", { name: "Message" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Send" })).toBeDefined();
  });
});

describe("History palette", () => {
  it("⌘K opens the palette; picking a project activates it, loads its artifacts, and sends the resume message", async () => {
    const fetchMock = appRouter({
      index: [
        [{ slug: "agent-harnesses", title: "Agent harnesses vs agent loops", status: "reported" }],
      ],
      files: { "projects/agent-harnesses/plan.md": "# The plan" },
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    const option = await screen.findByRole("option", {
      name: /Agent harnesses vs agent loops/,
    });

    await act(async () => {
      fireEvent.click(option);
    });

    // The resume message went to /api/chat verbatim.
    const chatCall = fetchMock.mock.calls.find(
      (call) => String(call[0]) === "/api/chat",
    );
    expect(chatCall).toBeDefined();
    expect(chatCall?.[1]).toEqual({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message:
          "Resume project agent-harnesses: continue from where it left off.",
      }),
    });

    // The picked project is active: the panel shows its slug and fetched
    // its artifacts (the ReportPanel follows activeSlug).
    expect(await screen.findByText("agent-harnesses")).toBeDefined();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.map((call) => String(call[0])),
      ).toContain("/api/memory/file?path=projects%2Fagent-harnesses%2Fplan.md");
    });
  });

  it("the History button opens the palette too", async () => {
    const fetchMock = appRouter({
      index: [[{ slug: "sse-framing", title: "SSE framing rules" }]],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "History" }));

    expect(
      await screen.findByRole("option", { name: /SSE framing rules/ }),
    ).toBeDefined();
  });

  it("typing a word of a project's title finds it (the slug is not the only search key)", async () => {
    const fetchMock = appRouter({
      index: [[{ slug: "harness-vs-loop", title: "Agent harness vs agent loop: top 3 cited differences" }]],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByRole("option", { name: /top 3 cited differences/ })).toBeDefined();

    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "differences" } });
    expect(await screen.findByRole("option", { name: /top 3 cited differences/ })).toBeDefined();

    // Nothing matches: the empty state, not a stale list.
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "no such project" } });
    expect(await screen.findByText("No projects found.")).toBeDefined();
  });

  it("a memory event touching index.json reloads the project list", async () => {
    const fetchMock = appRouter({
      index: [[], [{ slug: "fresh-project", title: "Fresh project" }]],
      chat: [
        sseStream([
          { type: "memory", file: "index.json" },
          { type: "done", usage },
        ]),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    // The mount load found nothing.
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter((call) => String(call[0]) === "/api/memory/index"),
      ).toHaveLength(1);
    });

    await sendChat("Research something");

    // The run registered a project: index.json was touched, the list reloaded…
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter((call) => String(call[0]) === "/api/memory/index"),
      ).toHaveLength(2);
    });
    // …and the palette now offers it.
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(
      await screen.findByRole("option", { name: /Fresh project/ }),
    ).toBeDefined();
  });
});

describe("Active slug tracking", () => {
  it("follows the latest project memory event across runs, not the first", async () => {
    const fetchMock = appRouter({
      chat: [
        sseStream([
          { type: "memory", file: "projects/first-topic/plan.md" },
          { type: "done", usage },
        ]),
        sseStream([
          { type: "memory", file: "projects/second-topic/plan.md" },
          { type: "done", usage },
        ]),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("Research the first topic");
    expect(await screen.findByText("first-topic")).toBeDefined();

    // A genuinely new topic in a later run moves the report panel.
    await sendChat("Now research a different topic");
    await waitFor(() => {
      expect(screen.getByText("second-topic")).toBeDefined();
      expect(screen.queryByText("first-topic")).toBeNull();
    });
  });

  it("a new topic mid-run moves the report panel to the latest project", async () => {
    const fetchMock = appRouter({
      chat: [
        sseStream([
          { type: "memory", file: "projects/old-topic/plan.md" },
          { type: "text", delta: "working" },
          { type: "memory", file: "projects/new-topic/plan.md" },
          { type: "done", usage },
        ]),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("go");

    await waitFor(() => {
      expect(screen.getByText("new-topic")).toBeDefined();
      expect(screen.queryByText("old-topic")).toBeNull();
    });
  });

  it("a history pick holds the panel until a newer project memory event arrives", async () => {
    const fetchMock = appRouter({
      index: [[{ slug: "picked-project", title: "Picked project", status: "reported" }]],
      chat: [
        sseStream([
          { type: "memory", file: "projects/old-project/plan.md" },
          { type: "done", usage },
        ]),
        sseStream([{ type: "done", usage }]),
        sseStream([
          { type: "memory", file: "projects/newer-project/plan.md" },
          { type: "done", usage },
        ]),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    // A first run leaves old-project active.
    await sendChat("Research the old project");
    expect(await screen.findByText("old-project")).toBeDefined();

    // Picking from history overrides the derivation (no newer project event).
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const option = await screen.findByRole("option", {
      name: /Picked project/,
    });
    await act(async () => {
      fireEvent.click(option);
    });
    expect(await screen.findByText("picked-project")).toBeDefined();
    expect(screen.queryByText("old-project")).toBeNull();

    // A later project event moves the panel again.
    await sendChat("Research something newer");
    await waitFor(() => {
      expect(screen.getByText("newer-project")).toBeDefined();
      expect(screen.queryByText("picked-project")).toBeNull();
    });
  });
});

describe("New research", () => {
  it("confirm resets the session, clears the chat, and clears the project view", async () => {
    const fetchMock = appRouter({
      chat: [
        sseStream([
          { type: "text", delta: "the answer" },
          { type: "memory", file: "projects/done-topic/plan.md" },
          { type: "done", usage },
        ]),
      ],
      files: { "projects/done-topic/plan.md": "# plan" },
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("Research the done topic");
    expect(await screen.findByText("done-topic")).toBeDefined();
    expect(screen.getByText("Research the done topic")).toBeDefined();

    // The confirm dialog gates the reset.
    fireEvent.click(screen.getByRole("button", { name: "New research" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText("Start new research?")
    ).toBeDefined();

    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Start new research" }),
      );
    });

    // The reset happened exactly once, on confirm only.
    expect(
      fetchMock.mock.calls.filter(
        (call) => String(call[0]) === "/api/session/reset",
      ),
    ).toHaveLength(1);

    // Chat cleared: empty-state prompt back, transcript gone.
    expect(screen.getByText("Ask a research question to begin.")).toBeDefined();
    expect(screen.queryByText("Research the done topic")).toBeNull();
    // Project view cleared: the report panel's empty state.
    expect(
      screen.getByText("Report artifacts appear once research begins.")
    ).toBeDefined();
    expect(screen.queryByText("done-topic")).toBeNull();
  });

  it("is disabled while a run streams (mid-run reset is Reset session's job)", async () => {
    const stream = pendingStream();
    const fetchMock = appRouter({ chat: [stream.response] });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
      target: { value: "go" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });

    const button = screen.getByRole("button", {
      name: "New research",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    // The run settles and the button comes back.
    await act(async () => {
      stream.end();
    });
    expect(
      (screen.getByRole("button", { name: "New research" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("a failed reset leaves the chat and project view alone", async () => {
    const fetchMock = appRouter({
      chat: [
        sseStream([
          { type: "memory", file: "projects/kept-topic/plan.md" },
          { type: "done", usage },
        ]),
      ],
      reset: () => jsonResponse({ ok: false, error: "agent refused" }, 500),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("Research the kept topic");
    expect(await screen.findByText("kept-topic")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "New research" }));
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Start new research" }),
      );
    });

    // The reset failed: nothing was cleared.
    expect(screen.getByText("Research the kept topic")).toBeDefined();
    expect(screen.getByText("kept-topic")).toBeDefined();
  });
});

describe("Live progress", () => {
  it("renders one row per tool call (closed with ✓), fetches as reads of their source, and errors apart from progress", async () => {
    const fetchMock = appRouter({
      chat: [
        sseStream([
          {
            type: "tool",
            name: "mcp__exa__web_search_exa",
            args: '{"query":"pi sdk"}',
            summary: "pi sdk",
            nested: true,
          },
          { type: "tool_end", name: "mcp__exa__web_search_exa" },
          { type: "tool", name: "mcp__exa__web_fetch_exa", summary: "example.com", nested: true },
          { type: "tool_end", name: "mcp__exa__web_fetch_exa" },
          { type: "error", message: "Exa rate limited" },
          { type: "done", usage },
        ]),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("go");

    // Two calls, two rows: each names what it did and is closed with a ✓.
    expect(await screen.findByText("Searching: 'pi sdk' ✓")).toBeDefined();
    expect(screen.getByText("Reading: example.com ✓")).toBeDefined();
    expect(screen.getAllByText(/^(Searching|Reading|Running)/)).toHaveLength(2);
    expect(screen.getByText("Exa rate limited")).toBeDefined();
    expect(
      screen.getByText("Run finished · 2 model calls · 1 tool call · 10 in · 5 out · 0 cache-read tokens"),
    ).toBeDefined();
  });

  it("an error marker is styled as an error, not as progress", async () => {
    const fetchMock = appRouter({
      chat: [sseStream([{ type: "error", message: "model exploded" }, { type: "done", usage }])],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("go");

    const row = (await screen.findByText("model exploded")).closest("[data-slot='marker']");
    expect(row).not.toBeNull();
    const classes = row
      ?.querySelector("[data-slot='marker-content']")
      ?.className.split(/\s+/);
    expect(classes).toContain("text-destructive");
  });
});

describe("Usage report", () => {
  it("a finished run ends with its usage row in the chat", async () => {
    const fetchMock = appRouter({
      chat: [sseStream([{ type: "text", delta: "the answer" }, { type: "done", usage }])],
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("Research something");

    // The cost of the run is visible in the transcript, after the answer.
    expect(
      await screen.findByText(
        "Run finished · 2 model calls · 1 tool call · 10 in · 5 out · 0 cache-read tokens",
      ),
    ).toBeDefined();
    expect(screen.getByText("the answer")).toBeDefined();
  });
});

describe("Reset session", () => {
  it("posts the reset without clearing the chat or the project view", async () => {
    const fetchMock = appRouter({
      chat: [
        sseStream([
          { type: "text", delta: "answer" },
          { type: "memory", file: "projects/kept-topic/plan.md" },
          { type: "done", usage },
        ]),
      ],
      files: { "projects/kept-topic/plan.md": "# kept" },
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await sendChat("Research the kept topic");
    expect(await screen.findByText("kept-topic")).toBeDefined();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reset session" }));
    });

    expect(
      fetchMock.mock.calls.filter(
        (call) => String(call[0]) === "/api/session/reset",
      ),
    ).toHaveLength(1);
    // Nothing cleared: the transcript and the project view remain.
    expect(screen.getByText("Research the kept topic")).toBeDefined();
    expect(screen.getByText("kept-topic")).toBeDefined();
  });
});
