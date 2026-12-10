// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReportPanel from "./ReportPanel";

// jsdom ships no ResizeObserver; the shared client-test pattern stubs the
// observer (no-op) for the test DOM (see src/App.test.tsx).
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}
// jsdom has no scrollIntoView; citation clicks scroll in a real browser.
Element.prototype.scrollIntoView = vi.fn();

// RTL auto-cleanup only runs when a global afterEach exists; this project has
// vitest globals off, so clean up explicitly.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const PLAN = "# Plan\n\n1. Search\n2. Read";
const SOURCES_1 = "[1] https://example.com/alpha — Alpha Paper — primary";
const NOTES_1 = "";
const REPORT = "## Findings\n\nA claim with a citation [1].";

describe("ReportPanel", () => {
  it("fetches artifacts on slug, refreshes on memory events, and routes citations to the sources row", async () => {
    const files = new Map<string, string>([
      ["projects/proj/plan.md", PLAN],
      ["projects/proj/sources.md", SOURCES_1],
      ["projects/proj/notes.md", NOTES_1],
      ["projects/proj/report.md", REPORT],
    ]);
    const fetchMock = vi.fn<(input: string | URL, init?: RequestInit) => Promise<Response>>(
      async (input) => {
        const url = new URL(String(input), "http://localhost");
        const path = url.searchParams.get("path") ?? "";
        const content = files.get(path);
        if (content === undefined) {
          return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
        }
        return jsonResponse({ path, content });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <ReportPanel activeSlug="proj" memoryFiles={["projects/proj/plan.md"]} />,
    );

    // Slug arrival fetched all four artifacts (the memory-event effect also
    // refetches the already-listed plan.md — idempotent, ticket-guarded).
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "Report" })).toBeDefined();
    });
    const fetched = fetchMock.mock.calls.map((call) => String(call[0]));
    for (const path of ["plan", "sources", "notes", "report"]) {
      expect(fetched).toContain(`/api/memory/file?path=projects%2Fproj%2F${path}.md`);
    }

    // Plan tab is the default and shows the fetched plan once it lands.
    await waitFor(() => {
      expect(screen.getByText(/1\. Search/)).toBeDefined();
    });

    // Activate the Sources tab first (inactive panels unmount): the queued row shows.
    fireEvent.click(screen.getByRole("tab", { name: "Sources" }));
    await waitFor(() => {
      expect(screen.getByText("queued")).toBeDefined();
    });

    // A memory event touching notes.md flips the [1] source to "read".
    files.set("projects/proj/notes.md", "[1] quote — a claim");
    await act(async () => {
      rerender(
        <ReportPanel
          activeSlug="proj"
          memoryFiles={["projects/proj/plan.md", "projects/proj/notes.md"]}
        />,
      );
    });
    await waitFor(() => {
      expect(screen.getByText("read")).toBeDefined();
    });

    // Citation click on the report tab: switches to Sources and scrolls the row.
    fireEvent.click(screen.getByRole("tab", { name: "Report" }));
    const citation = await screen.findByRole("link", { name: "[1]" });
    fireEvent.click(citation);
    await waitFor(() => {
      expect(screen.getByRole("tab", { selected: true, name: "Sources" })).toBeDefined();
    });
    await waitFor(() => {
      expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    });
    expect(document.getElementById("source-row-1")).not.toBeNull();
  });
});
