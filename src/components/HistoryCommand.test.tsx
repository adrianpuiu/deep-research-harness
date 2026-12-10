// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import HistoryCommand from "./HistoryCommand";
import type { ProjectEntry } from "@/hooks/useProjects";

// jsdom ships no ResizeObserver; cmdk's CommandList constructs one when the
// palette mounts, so stub the observer (no-op) for the test DOM.
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}
// jsdom has no scrollIntoView; cmdk scrolls the selected item in a real
// browser (the same stub ReportPanel.test.tsx uses for citation scrolls).
Element.prototype.scrollIntoView = vi.fn();

// RTL auto-cleanup only runs when a global afterEach exists; this project has
// vitest globals off (server tests import from "vitest"), so clean up explicitly.
afterEach(cleanup);

const PROJECTS: ProjectEntry[] = [
  {
    slug: "agent-harnesses",
    title: "Agent harnesses vs agent loops",
    status: "reported",
  },
  { slug: "sse-framing", title: "SSE framing rules", status: "planning" },
];

describe("HistoryCommand", () => {
  it("renders the project titles while open", async () => {
    render(
      <HistoryCommand
        open
        onOpenChange={() => {}}
        projects={PROJECTS}
        onPick={() => {}}
      />,
    );

    expect(
      await screen.findByText("Agent harnesses vs agent loops"),
    ).toBeDefined();
    expect(screen.getByText("SSE framing rules")).toBeDefined();
  });

  it("calls onPick with the project on click", async () => {
    const onPick = vi.fn();
    render(
      <HistoryCommand
        open
        onOpenChange={() => {}}
        projects={PROJECTS}
        onPick={onPick}
      />,
    );

    fireEvent.click(
      await screen.findByRole("option", {
        name: /Agent harnesses vs agent loops/,
      }),
    );

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(PROJECTS[0]);
  });

  it("finds a project by words of its title, not only by its slug", async () => {
    render(
      <HistoryCommand
        open
        onOpenChange={() => {}}
        projects={[
          { slug: "harness-vs-loop", title: "Agent harness vs agent loop: top 3 cited differences" },
          ...PROJECTS,
        ]}
        onPick={() => {}}
      />,
    );
    const input = await screen.findByRole("combobox");

    // A title word that appears in neither slug.
    fireEvent.change(input, { target: { value: "differences" } });
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /top 3 cited differences/ })).toBeDefined();
    });
    expect(screen.queryByRole("option", { name: /SSE framing rules/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /Agent harnesses vs agent loops/ })).toBeNull();

    // Multi-word title fragments…
    fireEvent.change(input, { target: { value: "top 3" } });
    await waitFor(() => {
      expect(screen.getAllByRole("option")).toHaveLength(1);
    });
    expect(screen.getByRole("option", { name: /top 3 cited differences/ })).toBeDefined();

    // …and the slug still works. (cmdk matches fuzzily, so "harness-vs" also
    // hits the "agent-harnesses … loops" item — the point is that the target
    // is found.)
    fireEvent.change(input, { target: { value: "harness-vs" } });
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /top 3 cited differences/ })).toBeDefined();
    });

    // A word from the OTHER project's title narrows to that one.
    fireEvent.change(input, { target: { value: "framing" } });
    await waitFor(() => {
      expect(screen.getAllByRole("option")).toHaveLength(1);
    });
    expect(screen.getByRole("option", { name: /SSE framing rules/ })).toBeDefined();
  });
});
