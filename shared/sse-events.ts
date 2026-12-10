/**
 * Shared SSE event protocol between the Express server and the React client.
 *
 * The server streams these as newline-delimited JSON over the `/api/chat`
 * SSE endpoint; the client consumes them to render live progress. Types only
 * — no runtime code — so both sides can import it freely.
 */

/** Coarse research status shown to the user, inferred server-side. */
export type StatusState = "thinking" | "searching" | "reading" | "writing" | "idle";

/** Server-computed usage for one run (authoritative; the brain never self-reports). */
export interface UsageReport {
  modelCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

/** One server → client event on the research stream. */
export type SseEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; args?: string; nested: boolean; phase?: string }
  | { type: "tool_end"; name: string }
  | { type: "status"; state: StatusState }
  | { type: "error"; message: string }
  | { type: "done"; usage: UsageReport }
  | { type: "memory"; file: string };
