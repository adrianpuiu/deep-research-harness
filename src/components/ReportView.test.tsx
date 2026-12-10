// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ReportView from "./ReportView";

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

const markdown = [
  "# Deep research report",
  "",
  "The framework binds tools tightly [1] and streams events [2].",
  "One claim cites a source that never made the table [7].",
].join("\n");

describe("ReportView", () => {
  it("renders the markdown structure (headings and paragraphs)", () => {
    render(<ReportView markdown={markdown} citations={[1, 2]} onCitation={() => {}} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Deep research report" })
    ).toBeDefined();
    expect(screen.getByText(/binds tools tightly/)).toBeDefined();
  });

  it("renders [n] as citation links only for rows that exist", () => {
    render(<ReportView markdown={markdown} citations={[1, 2]} onCitation={() => {}} />);

    expect(screen.getByRole("link", { name: "[1]" })).toBeDefined();
    expect(screen.getByRole("link", { name: "[2]" })).toBeDefined();
    // No matching row: the citation stays plain text, never a dead link.
    expect(screen.queryByRole("link", { name: "[7]" })).toBeNull();
    expect(screen.getByText(/never made the table \[7\]/)).toBeDefined();
  });

  it("calls onCitation(n) when a citation is clicked", () => {
    const onCitation = vi.fn();
    render(<ReportView markdown={markdown} citations={[1, 2]} onCitation={onCitation} />);

    fireEvent.click(screen.getByRole("link", { name: "[1]" }));

    expect(onCitation).toHaveBeenCalledTimes(1);
    expect(onCitation).toHaveBeenCalledWith(1);
  });
});
