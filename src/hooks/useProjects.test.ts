// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useProjects } from "./useProjects";

// jsdom ships no ResizeObserver; the shared client-test pattern stubs the
// observer (no-op) for the test DOM (see src/App.test.tsx). Hook-only tests
// do not mount cmdk's list, but the stub keeps this file consistent.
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
// vitest globals off (server tests import from "vitest"), so clean up explicitly.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("useProjects", () => {
  it("loads the project list from GET /api/memory/index on mount", async () => {
    const fetchMock = vi.fn<
      (input: string | URL, init?: RequestInit) => Promise<Response>
    >(async () =>
      jsonResponse([{ slug: "agent-harnesses", title: "Agent harnesses" }]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useProjects());

    await waitFor(() => {
      expect(result.current.projects).toEqual([
        { slug: "agent-harnesses", title: "Agent harnesses" },
      ]);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/memory/index");
  });

  it("reload() re-fetches the index and replaces the list", async () => {
    const fetchMock = vi
      .fn<(input: string | URL, init?: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () =>
        jsonResponse([{ slug: "one", title: "One" }]),
      )
      .mockImplementationOnce(async () =>
        jsonResponse([
          { slug: "one", title: "One" },
          { slug: "two", title: "Two" },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useProjects());
    await waitFor(() => {
      expect(result.current.projects).toHaveLength(1);
    });

    await act(async () => {
      await result.current.reload();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/memory/index");
    expect(result.current.projects.map((project) => project.slug)).toEqual([
      "one",
      "two",
    ]);
  });

  it("tolerates extra fields and skips entries without a slug and title", async () => {
    const full = {
      slug: "ok",
      title: "OK",
      question: "why?",
      created: "2026-01-01",
      updated: "2026-01-02",
      status: "reported",
      extra: "tolerated",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse([full, { title: "no slug" }, { slug: "no-title" }, "junk"]),
      ),
    );

    const { result } = renderHook(() => useProjects());

    // The well-formed entry passes through with its extra field intact.
    await waitFor(() => {
      expect(result.current.projects).toEqual([full]);
    });
  });

  it("keeps the previous list when a reload fails", async () => {
    const fetchMock = vi
      .fn<(input: string | URL, init?: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () =>
        jsonResponse([{ slug: "one", title: "One" }]),
      )
      .mockImplementationOnce(async () =>
        jsonResponse({ error: "boom" }, 500),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useProjects());
    await waitFor(() => {
      expect(result.current.projects).toHaveLength(1);
    });

    await act(async () => {
      await result.current.reload();
    });

    // A dead index must not wipe the history the user can still pick from.
    expect(result.current.projects).toHaveLength(1);
  });
});
