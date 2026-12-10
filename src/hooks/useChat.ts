import { useCallback, useReducer, useRef } from "react";
import type { SseEvent, StatusState, UsageReport } from "../../shared/sse-events.js";
import { isFetchTool, summarizeToolArgs } from "../../shared/tool-display.js";
import { formatUsageLine } from "../../shared/usage-format.js";
import { streamSse } from "@/lib/sse-client";

/**
 * One rendered chat row: a user/assistant message or a marker. `kind` tells
 * marker rows apart so each is styled for what it is — a tool call in flight
 * or finished, a failure, or the run's usage report.
 */
export interface ChatItem {
  id: string;
  role: "user" | "assistant" | "marker";
  text: string;
  /** Marker flavor: a tool call (`tool`), a failure (`error`), or the run's usage report (`usage`). */
  kind?: "tool" | "error" | "usage";
  /**
   * Tool markers: how the call ended — absent while it is in flight. `ok` and
   * `failed` come from its `tool_end`; `interrupted` means the run ended
   * under it (an aborted run), so it neither finished nor failed.
   */
  closed?: "ok" | "failed" | "interrupted";
  /** Tool markers: the tool name — what `tool_end` matches on when the wire carries no call id. */
  toolName?: string;
  /** Tool markers: the SDK's tool-call id, shared with the matching `tool_end`. */
  toolCallId?: string;
}

/** The chat surface consumed by ChatPanel (and, later, the report shell). */
export interface UseChatResult {
  messages: ChatItem[];
  status: StatusState;
  usage: UsageReport | null;
  streaming: boolean;
  memoryFiles: string[];
  send(text: string): Promise<void>;
  /** Reset to the initial state — the New-research flow. Called only on a
   * settled run (streaming is already false); resets messages, status,
   * usage, and memoryFiles. */
  clear(): void;
}

/**
 * Describe a tool event for the progress markers: an Exa search names its
 * query ("Searching: 'pi sdk'"), an Exa fetch its source ("Reading:
 * example.com"), anything else the tool and, when known, what it acts on
 * ("Running: bash · ls"). `summary` is the server's, derived from the parsed
 * args before truncation, and wins; parsing `args` here is only the fallback.
 * Exported for tests.
 */
export function describeTool(name: string, args?: string, summary?: string): string {
  const detail = summary ?? summarizeToolArgs(parseJson(args));
  if (name.startsWith("mcp__exa__")) {
    if (isFetchTool(name)) return detail === undefined ? "Reading" : `Reading: ${detail}`;
    return detail === undefined ? "Searching" : `Searching: '${detail}'`;
  }
  return detail === undefined ? `Running: ${name}` : `Running: ${name} · ${detail}`;
}

/** The args JSON parsed to a value; undefined when absent or unparseable (truncated). */
function parseJson(args: string | undefined): unknown {
  if (args === undefined) return undefined;
  try {
    return JSON.parse(args);
  } catch {
    return undefined;
  }
}

interface ChatState {
  messages: ChatItem[];
  status: StatusState;
  usage: UsageReport | null;
  streaming: boolean;
  memoryFiles: string[];
}

const initialState: ChatState = {
  messages: [],
  status: "idle",
  usage: null,
  streaming: false,
  memoryFiles: [],
};

type ChatAction =
  | { type: "send"; id: string; text: string }
  | { type: "event"; id: string; event: SseEvent }
  | { type: "fail"; id: string; message: string }
  | { type: "marker"; id: string; message: string }
  | { type: "clear" };

function reducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "send":
      // Every send lands in the transcript (steer messages included); a
      // fresh chat run is streaming from this moment.
      return {
        ...state,
        messages: [...state.messages, { id: action.id, role: "user", text: action.text }],
        streaming: true,
      };
    case "event":
      return applyEvent(state, action.id, action.event);
    case "fail":
      // Transport-level failure (fetch rejection, non-2xx, stream ended
      // without done): surface as an error marker and unwedge the input.
      return {
        ...state,
        messages: [...state.messages, { id: action.id, role: "marker", kind: "error", text: action.message }],
        streaming: false,
      };
    case "marker":
      // Marker only: the failed POST did not end the run (it is still live
      // server-side), so `streaming` must not change.
      return {
        ...state,
        messages: [...state.messages, { id: action.id, role: "marker", kind: "error", text: action.message }],
      };
    case "clear":
      // New-research flow: back to the pristine state. Callers clear only
      // after a settled run, so streaming is already false here.
      return initialState;
  }
}

/** Wire-event reducer semantics (one case per SseEvent variant). */
function applyEvent(state: ChatState, id: string, event: SseEvent): ChatState {
  switch (event.type) {
    case "text": {
      // Deltas append to the trailing assistant item, created if absent.
      const last = state.messages.at(-1);
      if (last !== undefined && last.role === "assistant") {
        const messages = state.messages.slice(0, -1);
        messages.push({ ...last, text: last.text + event.delta });
        return { ...state, messages };
      }
      return {
        ...state,
        messages: [...state.messages, { id, role: "assistant", text: event.delta }],
      };
    }
    case "tool":
      return {
        ...state,
        messages: [
          ...state.messages,
          {
            id,
            role: "marker",
            kind: "tool",
            text: describeTool(event.name, event.args, event.summary),
            toolName: event.name,
            ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
          },
        ],
      };
    case "tool_end": {
      // The call's own row is updated in place — one row per call, closed
      // with ✓ (or ✗ for a failed call), never a second identical row.
      const index = openToolIndex(state.messages, event);
      if (index === -1) return state;
      const row = state.messages[index];
      const failed = event.isError === true;
      const closed: "ok" | "failed" = failed ? "failed" : "ok";
      return replaceAt(state, index, {
        ...row,
        text: `${row.text} ${failed ? "✗" : "✓"}`,
        closed,
      });
    }
    case "status":
      return { ...state, status: event.state };
    case "error":
      // The server still ends the run with `done` after an error event, so
      // only the marker is added here; `done` clears the streaming flag.
      return {
        ...state,
        messages: [...state.messages, { id, role: "marker", kind: "error", text: event.message }],
      };
    case "done": {
      // Rows still open when the run ends stop looking in flight — but
      // never earn a ✓ they did not get.
      const messages = state.messages.map(
        (item): ChatItem =>
          item.kind === "tool" && item.closed === undefined
            ? { ...item, closed: "interrupted" }
            : item,
      );
      // The run's cost stays visible in the transcript: a usage row is
      // appended after the last message, and the report is kept on state.
      const usageRow: ChatItem = {
        id,
        role: "marker",
        kind: "usage",
        text: formatUsageLine(event.usage),
      };
      return {
        ...state,
        usage: event.usage,
        streaming: false,
        messages: [...messages, usageRow],
      };
    }
    case "memory":
      return { ...state, memoryFiles: [...state.memoryFiles, event.file] };
  }
}

/**
 * The tool row a `tool_end` belongs to: the most recent row still open with
 * the same call id — or, when the wire carries no ids, the same tool name.
 * −1 when no open row matches (nothing to close).
 *
 * One row per tool call: the row opens on `tool` and `tool_end` updates it
 * in place (✓, or ✗ for a failed call). Before this, every call rendered
 * twice — the E2E run showed 60 markers for 30 calls.
 */
function openToolIndex(
  messages: ChatItem[],
  event: Extract<SseEvent, { type: "tool_end" }>,
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index];
    if (row.kind !== "tool" || row.closed !== undefined) continue;
    if (row.toolCallId !== undefined && event.toolCallId !== undefined) {
      if (row.toolCallId === event.toolCallId) return index;
    } else if (row.toolName === event.name) {
      return index;
    }
  }
  return -1;
}

/** A copy of `state` with the row at `index` replaced (the list is never mutated). */
function replaceAt(state: ChatState, index: number, row: ChatItem): ChatState {
  const messages = state.messages.slice();
  messages[index] = row;
  return { ...state, messages };
}

/** A message for an unknown-shaped failure (fetch or server reply). */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The `error`/`message` field of a non-OK JSON response, if one exists. */
async function responseMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown; message?: unknown };
    for (const field of [body.error, body.message]) {
      if (typeof field === "string" && field.length > 0) return field;
    }
  } catch {
    // Non-JSON body: fall through to the status line.
  }
  return `request failed (${response.status})`;
}

export function useChat(): UseChatResult {
  const [state, dispatch] = useReducer(reducer, initialState);
  /** Mirrors `state.streaming` for routing inside `send`, set synchronously
   * so two sends in the same tick route correctly. */
  const streamingRef = useRef(false);
  const nextId = useRef(0);
  const id = (): string => `item-${++nextId.current}`;

  const send = useCallback(async (text: string): Promise<void> => {
    dispatch({ type: "send", id: id(), text });

    if (streamingRef.current) {
      // Steering the active run: a plain JSON POST; its reply carries no
      // events. A 409 (run just ended server-side) surfaces as an error
      // marker and unwedges the input for a fresh chat send.
      try {
        const response = await fetch("/api/steer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text }),
        });
        if (!response.ok) {
          // The server has no active run: mirror the reducer's unwedging
          // (the `fail` action) so routing agrees with the reported
          // streaming state on the next send.
          streamingRef.current = false;
          dispatch({ type: "fail", id: id(), message: await responseMessage(response) });
        }
      } catch (error) {
        // The steer POST itself failed, but the run is still live
        // server-side: surface the failure without ending the stream.
        dispatch({ type: "marker", id: id(), message: messageOf(error) });
      }
      return;
    }

    streamingRef.current = true;
    let sawDone = false;
    try {
      await streamSse("/api/chat", { message: text }, (event) => {
        if (event.type === "done") {
          sawDone = true;
          streamingRef.current = false;
        }
        dispatch({ type: "event", id: id(), event });
      });
    } catch (error) {
      streamingRef.current = false;
      dispatch({ type: "fail", id: id(), message: messageOf(error) });
      return;
    }
    if (!sawDone) {
      // Protocol contract: every chat stream ends with `done`. One that ends
      // without it (server crash, proxy hiccup) must not wedge the client in
      // steer mode forever.
      streamingRef.current = false;
      dispatch({ type: "fail", id: id(), message: "stream ended without a done event" });
    }
  }, []);

  const clear = useCallback((): void => {
    // Keep routing in lockstep with the reducer: a cleared hook must send
    // fresh runs to /api/chat, never to /api/steer. (Callers clear only on
    // a settled run, so this is a no-op in the sanctioned flow.)
    streamingRef.current = false;
    dispatch({ type: "clear" });
  }, []);

  return {
    messages: state.messages,
    status: state.status,
    usage: state.usage,
    streaming: state.streaming,
    memoryFiles: state.memoryFiles,
    send,
    clear,
  };
}
