import { afterEach, describe, expect, it, vi } from "vitest";
import type { SseEvent } from "../../shared/sse-events.js";
import { streamSse } from "./sse-client";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Build a fetch Response whose body streams the given chunks in order. */
function sseResponse(chunks: string[], init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, init);
}

/** An onEvent sink that records everything it receives. */
function sink(): { events: SseEvent[]; onEvent: (event: SseEvent) => void } {
  const events: SseEvent[] = [];
  return { events, onEvent: (event) => void events.push(event) };
}

describe("streamSse", () => {
  it("POSTs the body as JSON and delivers both frames' events in order across chunk boundaries", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () =>
      sseResponse([
        // Frame split across two reads, plus a second frame arriving in the
        // same chunk as the tail of the first: the parser must buffer.
        'data: {"type":"text","delta":"Hel',
        'lo"}\n\ndata: {"type":"text","delta":" world"}',
        "\n\n",
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { events, onEvent } = sink();
    await streamSse("/api/chat", { message: "hi" }, onEvent);

    expect(events).toEqual([
      { type: "text", delta: "Hello" },
      { type: "text", delta: " world" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      },
    ]);
  });

  it("skips malformed JSON frames and non-data lines without throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([
          "data: {not json}\n\n",
          ": comment frames are not data\n\n",
          'data: {"type":"status","state":"thinking"}\n\n',
        ]),
      ),
    );

    const { events, onEvent } = sink();
    await expect(streamSse("/api/chat", {}, onEvent)).resolves.toBeUndefined();
    expect(events).toEqual([{ type: "status", state: "thinking" }]);
  });

  it("delivers a final frame whose stream ends without the trailing blank line", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(['data: {"type":"memory","file":"projects/a/report.md"}']),
      ),
    );

    const { events, onEvent } = sink();
    await streamSse("/api/chat", {}, onEvent);

    expect(events).toEqual([{ type: "memory", file: "projects/a/report.md" }]);
  });

  it("rejects when the server answers a non-2xx status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse([], { status: 400 })));

    const { onEvent } = sink();
    await expect(streamSse("/api/chat", {}, onEvent)).rejects.toThrow(/400/);
  });
});
