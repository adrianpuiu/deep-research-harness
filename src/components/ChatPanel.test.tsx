// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ChatPanel from "./ChatPanel";
import type { ChatItem } from "@/hooks/useChat";

// jsdom ships no ResizeObserver; the message scroller constructs one when the
// chat view mounts, so stub the observer (no-op) for the test DOM.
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

const USAGE_TEXT =
  "Run finished · 12 model calls · 30 tool calls · 40.1k in · 15.3k out · 285.4k cache-read tokens";

const noopSend = async (): Promise<void> => {};

/** The marker row (the `Marker` root) that renders `text`. */
function markerRow(text: string): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>("[data-slot='marker']");
  expect(row).not.toBeNull();
  return row as HTMLElement;
}

/** The lucide icon class a row renders (e.g. `lucide-gauge`), absent if none. */
function iconOf(row: HTMLElement): string | undefined {
  const classes = row.querySelector("svg")?.getAttribute("class")?.split(/\s+/) ?? [];
  return classes.find((name) => name.startsWith("lucide-") && name !== "lucide");
}

/** The marker row's text classes as tokens (no substring matches). */
function contentClassesOf(row: HTMLElement): string[] {
  return (
    row
      .querySelector("[data-slot='marker-content']")
      ?.className.split(/\s+/) ?? []
  );
}

describe("ChatPanel — usage report", () => {
  it("renders the run's usage report as its own transcript row", () => {
    const messages: ChatItem[] = [
      { id: "u1", role: "user", text: "What is pi?" },
      { id: "a1", role: "assistant", text: "A coding agent SDK." },
      { id: "m1", role: "marker", text: "Searching: 'pi sdk' ✓" },
      { id: "m2", role: "marker", kind: "usage", text: USAGE_TEXT },
    ];
    render(<ChatPanel messages={messages} status="idle" streaming={false} send={noopSend} />);

    expect(screen.getByText(USAGE_TEXT)).toBeDefined();
  });

  it("styles the usage row apart from progress markers: its own icon, full-strength text", () => {
    const messages: ChatItem[] = [
      { id: "m1", role: "marker", text: "Searching: 'pi sdk' ✓" },
      { id: "m2", role: "marker", kind: "usage", text: USAGE_TEXT },
    ];
    render(<ChatPanel messages={messages} status="idle" streaming={false} send={noopSend} />);

    const usage = markerRow(USAGE_TEXT);
    const progress = markerRow("Searching: 'pi sdk' ✓");

    // The cost line reads at full strength and carries a gauge icon…
    expect(contentClassesOf(usage)).toContain("text-foreground");
    expect(iconOf(usage)).toBe("lucide-gauge");
    // …while a progress marker stays a muted chevron line.
    expect(contentClassesOf(progress)).not.toContain("text-foreground");
    expect(iconOf(progress)).toBe("lucide-chevron-right");
  });
});

/** Tool rows in each state the reducer produces. */
const OPEN_SEARCH: ChatItem = {
  id: "t1",
  role: "marker",
  kind: "tool",
  text: "Searching: 'pi sdk'",
  toolName: "mcp__exa__web_search_exa",
};
const DONE_READ: ChatItem = {
  id: "t2",
  role: "marker",
  kind: "tool",
  text: "Reading: example.com ✓",
  closed: "ok",
  toolName: "mcp__exa__web_fetch_exa",
};
const FAILED_READ: ChatItem = { ...DONE_READ, id: "t3", text: "Reading: example.com ✗", closed: "failed" };
const INTERRUPTED_READ: ChatItem = { ...DONE_READ, id: "t4", text: "Reading: example.com", closed: "interrupted" };

function renderMarkers(messages: ChatItem[]): void {
  render(<ChatPanel messages={messages} status="idle" streaming={false} send={noopSend} />);
}

describe("ChatPanel — progress and error markers", () => {
  it("styles an error marker as an error (alert icon, destructive text), not as progress", () => {
    renderMarkers([OPEN_SEARCH, { id: "e1", role: "marker", kind: "error", text: "model exploded" }]);

    const error = markerRow("model exploded");
    const progress = markerRow("Searching: 'pi sdk'");
    // (lucide names its icon classes after the glyph: CircleAlertIcon →
    // `lucide-circle-exclamation-point`.)
    expect(iconOf(error)).toBe("lucide-circle-exclamation-point");
    expect(contentClassesOf(error)).toContain("text-destructive");
    // A tool row carries neither the error icon nor the error color.
    expect(iconOf(progress)).toBe("lucide-chevron-right");
    expect(contentClassesOf(progress)).not.toContain("text-destructive");
  });

  it("tells an in-flight call, a finished one, a failed one and an interrupted one apart", () => {
    renderMarkers([OPEN_SEARCH, DONE_READ, FAILED_READ, INTERRUPTED_READ]);

    const open = markerRow("Searching: 'pi sdk'");
    expect(iconOf(open)).toBe("lucide-chevron-right");
    expect(contentClassesOf(open)).not.toContain("opacity-60");

    // Finished: a check, settled (dimmed), not an error.
    const done = markerRow("Reading: example.com ✓");
    expect(iconOf(done)).toBe("lucide-check");
    expect(contentClassesOf(done)).toContain("opacity-60");
    expect(contentClassesOf(done)).not.toContain("text-destructive");

    // Failed: an error look — never a plain progress line.
    const failed = markerRow("Reading: example.com ✗");
    expect(iconOf(failed)).toBe("lucide-circle-x");
    expect(contentClassesOf(failed)).toContain("text-destructive");

    // Interrupted by the run ending: settled (dimmed), but no check.
    const interrupted = markerRow("Reading: example.com");
    expect(iconOf(interrupted)).not.toBe("lucide-check");
    expect(contentClassesOf(interrupted)).toContain("opacity-60");
  });
});
