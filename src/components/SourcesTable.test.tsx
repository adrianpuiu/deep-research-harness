// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SourcesTable from "./SourcesTable";
import type { SourceRow } from "@/lib/parse-sources";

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

// RTL auto-cleanup only runs when a global afterEach exists; this project has
// vitest globals off, so clean up explicitly.
afterEach(cleanup);

const rows: SourceRow[] = [
  { n: 1, url: "https://example.com/alpha", title: "Alpha Paper", note: "primary source", status: "read" },
  { n: 2, url: "https://example.com/beta", title: "Beta Docs", note: "⏭ skipped: paywalled", status: "skipped" },
  { n: 3, url: "https://example.com/gamma", title: "Gamma Post", note: "queued for reading", status: "queued" },
];

describe("SourcesTable", () => {
  it("renders each row's title link, url, and status badge", () => {
    render(<SourcesTable rows={rows} />);

    for (const row of rows) {
      const link = screen.getByRole("link", { name: row.title });
      expect(link.getAttribute("href")).toBe(row.url);
      expect(screen.getByText(row.url)).toBeDefined();
    }
    expect(screen.getByText("read")).toBeDefined();
    expect(screen.getByText("skipped")).toBeDefined();
    expect(screen.getByText("queued")).toBeDefined();
  });

  it("gives rows the source-row-<n> ids that report citations anchor to", () => {
    render(<SourcesTable rows={rows} />);

    for (const row of rows) {
      expect(document.getElementById(`source-row-${row.n}`)).not.toBeNull();
    }
  });
});
