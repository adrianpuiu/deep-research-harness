import type { SseEvent } from "../../shared/sse-events.js";

/**
 * POST `body` to `url` as JSON and stream the SSE response back, invoking
 * `onEvent` once per `data: <json>` frame.
 *
 * Transport only: it knows nothing about event semantics. The byte stream is
 * buffered across chunk boundaries and split on `\n\n` frame terminators; a
 * frame whose data payload is not valid JSON is skipped, never thrown — one
 * bad frame must not kill the stream. The returned promise resolves when the
 * body stream ends and rejects on transport failure (network error, non-2xx
 * status, missing body).
 */
export async function streamSse(
  url: string,
  body: unknown,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`request failed (${response.status})`);
  }
  if (!response.body) {
    throw new Error("request failed (empty body)");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // `stream: true` keeps a multi-byte UTF-8 sequence split across chunks
    // pending in the decoder instead of emitting replacement characters.
    buffer += decoder.decode(value, { stream: true });
    buffer = drainFrames(buffer, onEvent);
  }
  // Flush the decoder and any final frame whose stream ended without the
  // trailing blank line (a truncated frame fails to parse and is skipped).
  buffer += decoder.decode();
  emitFrame(buffer, onEvent);
}

/** Emit every complete `\n\n`-terminated frame; return the unparsed remainder. */
function drainFrames(buffer: string, onEvent: (event: SseEvent) => void): string {
  for (;;) {
    const boundary = buffer.indexOf("\n\n");
    if (boundary === -1) return buffer;
    emitFrame(buffer.slice(0, boundary), onEvent);
    buffer = buffer.slice(boundary + 2);
  }
}

/**
 * Parse one SSE frame per the spec: `data:` lines are joined with `\n`
 * (comments, `event:`/`id:`/`retry:` lines are ignored). The joined payload
 * must be a JSON `SseEvent`; anything else is skipped.
 */
function emitFrame(frame: string, onEvent: (event: SseEvent) => void): void {
  const dataLines: string[] = [];
  for (const line of frame.split("\n")) {
    if (!line.startsWith("data:")) continue;
    // Per spec: strip exactly one leading space after the field name.
    dataLines.push(line.startsWith("data: ") ? line.slice("data: ".length) : line.slice("data:".length));
  }
  if (dataLines.length === 0) return;
  try {
    onEvent(JSON.parse(dataLines.join("\n")) as SseEvent);
  } catch {
    // Malformed JSON frame: skip it and keep streaming.
  }
}
