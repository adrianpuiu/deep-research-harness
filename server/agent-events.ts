import type { SseEvent, StatusState, UsageReport } from "../shared/sse-events.js";
import { isFetchTool, summarizeToolArgs } from "../shared/tool-display.js";

/**
 * Pure mapping from pi SDK session events to the app's SSE protocol.
 *
 * No I/O, no express, no SDK imports: `RawSessionEvent` is a loose structural
 * stand-in for the SDK's session events, so tests (and Task 4's session
 * adapter) need no SDK dependency. The raw event shapes mirror
 * `AgentSessionEvent` from `@earendil-works/pi-coding-agent`.
 */

/** Longest display string for tool args in a `tool` event, `…` included. */
export const MAX_TOOL_ARGS_DISPLAY = 200;

/** Usage fields the pi SDK reports per assistant message. */
export interface UsageFields {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
}

/** `message_update` — assistant message streaming events (text/thinking deltas). */
export interface RawMessageUpdateEvent {
  type: "message_update";
  assistantMessageEvent: { type: string; delta?: string };
}

/** `tool_execution_start` — a tool call began; nested when `parentToolCallId` is set. */
export interface RawToolExecutionStartEvent {
  type: "tool_execution_start";
  /** The SDK's tool-call id; pairs the start with its `tool_execution_end`. */
  toolCallId?: string;
  toolName: string;
  args?: unknown;
  parentToolCallId?: string;
}

/** `tool_execution_end` — a tool call finished; nested when `parentToolCallId` is set. */
export interface RawToolExecutionEndEvent {
  type: "tool_execution_end";
  toolCallId?: string;
  toolName: string;
  /** The SDK sets it when the tool returned an error result. */
  isError?: boolean;
  parentToolCallId?: string;
}

/** Any other pi session event (agent_start, turn_end, tool_execution_update, …). */
export interface RawOtherSessionEvent {
  type: string;
  [key: string]: unknown;
}

/**
 * Structural union of pi session events this app maps. Deliberately loose:
 * the catch-all member accepts anything, so narrowing needs the type guards
 * below (a plain discriminated union cannot express "every other type").
 */
export type RawSessionEvent =
  | RawMessageUpdateEvent
  | RawToolExecutionStartEvent
  | RawToolExecutionEndEvent
  | RawOtherSessionEvent;

function isMessageUpdate(event: RawSessionEvent): event is RawMessageUpdateEvent {
  return event.type === "message_update";
}

function isToolExecutionStart(event: RawSessionEvent): event is RawToolExecutionStartEvent {
  return event.type === "tool_execution_start";
}

function isToolExecutionEnd(event: RawSessionEvent): event is RawToolExecutionEndEvent {
  return event.type === "tool_execution_end";
}

/**
 * JSON-stringify tool args for display and truncate to MAX_TOOL_ARGS_DISPLAY
 * characters (the trailing `…` counts toward the budget). Returns undefined
 * when there is nothing to show.
 */
export function truncateForDisplay(args: unknown): string | undefined {
  if (args === undefined) return undefined;
  const json = JSON.stringify(args);
  if (json === undefined) return undefined;
  if (json.length <= MAX_TOOL_ARGS_DISPLAY) return json;
  return json.slice(0, MAX_TOOL_ARGS_DISPLAY - 1) + "…";
}

/**
 * Infer the research status from a tool name — no brain cooperation:
 * search-style exa MCP → searching; fetch/crawl-style exa MCP and bash →
 * reading; write/edit → writing; else thinking.
 */
export function inferStatusFromTool(toolName: string): StatusState {
  if (toolName.startsWith("mcp__exa__")) return isFetchTool(toolName) ? "reading" : "searching";
  if (toolName === "bash") return "reading";
  if (toolName === "write" || toolName === "edit") return "writing";
  return "thinking";
}

/**
 * Map one pi session event to zero or more SSE events.
 *
 * Nested tool calls (`parentToolCallId` set — calls made inside a codemode
 * script) are forwarded like top-level ones so the UI can show per-fetch
 * progress inside a batch. `phase` stays unset in v1. `message_update` maps
 * only text deltas; thinking deltas stay private. Everything else maps to
 * nothing.
 *
 * `tool` and `tool_end` carry the SDK's `toolCallId` when present, so the
 * client can pair an end with its start (parallel calls share tool names).
 */
export function sessionEventToSse(event: RawSessionEvent): SseEvent[] {
  if (isMessageUpdate(event)) {
    const { assistantMessageEvent } = event;
    if (
      assistantMessageEvent.type === "text_delta" &&
      typeof assistantMessageEvent.delta === "string"
    ) {
      return [{ type: "text", delta: assistantMessageEvent.delta }];
    }
    return [];
  }
  if (isToolExecutionStart(event)) {
    const args = truncateForDisplay(event.args);
    // Derived from the PARSED args, before truncation: a cut JSON blob
    // usually loses the very field that says what the call is.
    const summary = summarizeToolArgs(event.args);
    const nested = event.parentToolCallId !== undefined;
    return [
      {
        type: "tool",
        name: event.toolName,
        ...(args === undefined ? {} : { args }),
        ...(summary === undefined ? {} : { summary }),
        ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
        nested,
      },
    ];
  }
  if (isToolExecutionEnd(event)) {
    return [
      {
        type: "tool_end",
        name: event.toolName,
        ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
        ...(event.isError ? { isError: true } : {}),
      },
    ];
  }
  return [];
}

/**
 * Server-computed usage for a run: token fields summed across the run's
 * assistant messages, modelCalls = message count; toolCalls is counted by
 * the caller (tool_execution_start events seen during the run).
 */
export function computeUsage(messages: UsageFields[], toolCalls: number): UsageReport {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  for (const message of messages) {
    inputTokens += message.inputTokens ?? 0;
    outputTokens += message.outputTokens ?? 0;
    cacheReadTokens += message.cacheReadInputTokens ?? 0;
  }
  return {
    modelCalls: messages.length,
    toolCalls,
    inputTokens,
    outputTokens,
    cacheReadTokens,
  };
}
