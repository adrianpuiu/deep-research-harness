import type { UsageReport } from "./sse-events.js";

/**
 * One-line, human-readable usage report for a finished run — the same text on
 * both sides of the wire: the client appends it to the chat as the usage
 * marker (spec: "cost is visible"), the server logs it. Pure and dependency-free
 * so both the Express server and the Vite client import it from `shared/`.
 */

/** A token count, compact: `10`, `999`, `1k`, `40.1k`, `1.23M`. */
export function formatTokenCount(count: number): string {
  if (count < 1000) return String(count);
  const compact = (value: number, digits: number): string =>
    value.toFixed(digits).replace(/\.?0+$/, "");
  if (count < 1_000_000) return `${compact(count / 1000, 1)}k`;
  return `${compact(count / 1_000_000, 2)}M`;
}

function calls(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * The usage line for a run, e.g.
 * `Run finished · 12 model calls · 30 tool calls · 40.1k in · 15.3k out · 285.4k cache-read tokens`.
 */
export function formatUsageLine(usage: UsageReport): string {
  return (
    `Run finished · ${calls(usage.modelCalls, "model call")}` +
    ` · ${calls(usage.toolCalls, "tool call")}` +
    ` · ${formatTokenCount(usage.inputTokens)} in` +
    ` · ${formatTokenCount(usage.outputTokens)} out` +
    ` · ${formatTokenCount(usage.cacheReadTokens)} cache-read tokens`
  );
}
