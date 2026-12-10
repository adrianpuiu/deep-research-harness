import { useCallback, useReducer, useRef } from "react";
import type { SseEvent, StatusState, UsageReport } from "../../shared/sse-events.js";
import { formatUsageLine } from "../../shared/usage-format.js";
import { streamSse } from "@/lib/sse-client";

/**
 * One rendered chat row: a user/assistant message or a progress marker.
 * `kind` tells marker rows apart so each can be styled for what it is —
 * a run's usage report must not read like another progress line.
 */
export interface ChatItem {
  id: string;
  role: "user" | "assistant" | "marker";
  text: string;
  kind?: "usage";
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
 * Describe a tool event for the progress markers: Exa searches name the
 * parsed query ("Searching: 'pi sdk'"); everything else names the tool
 * ("Running: bash"). Exported for tests.
 */
export function describeTool(name: string, args?: string): string {
  if (name.startsWith("mcp__exa")) {
    const query = extractQuery(args);
    return query === undefined ? "Searching" : `Searching: '${query}'`;
  }
  return `Running: ${name}`;
}

/** The string `query` field of the args JSON, when it parses to one. */
function extractQuery(args: string | undefined): string | undefined {
  if (args === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(args);
    if (typeof parsed === "object" && parsed !== null && "query" in parsed) {
      const query = (parsed as { query?: unknown }).query;
      if (typeof query === "string" && query.length > 0) return query;
    }
  } catch {
    // Unparseable args: describe the search without a query.
  }
  return undefined;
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
        messages: [...state.messages, { id: action.id, role: "marker", text: action.message }],
        streaming: false,
      };
    case "marker":
      // Marker only: the failed POST did not end the run (it is still live
      // server-side), so `streaming` must not change.
      return {
        ...state,
        messages: [...state.messages, { id: action.id, role: "marker", text: action.message }],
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
        messages: [...state.messages, { id, role: "marker", text: describeTool(event.name, event.args) }],
      };
    case "tool_end":
      return {
        ...state,
        messages: [...state.messages, { id, role: "marker", text: describeTool(event.name) }],
      };
    case "status":
      return { ...state, status: event.state };
    case "error":
      // The server still ends the run with `done` after an error event, so
      // only the marker is added here; `done` clears the streaming flag.
      return {
        ...state,
        messages: [...state.messages, { id, role: "marker", text: event.message }],
      };
    case "done": {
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
        messages: [...state.messages, usageRow],
      };
    }
    case "memory":
      return { ...state, memoryFiles: [...state.memoryFiles, event.file] };
  }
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
