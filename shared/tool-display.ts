/**
 * Tool-call display helpers shared by the server and the client.
 *
 * The server derives a tool call's `summary` from the PARSED args before they
 * are truncated for the wire (a cut JSON blob usually loses the very field
 * that says what the call is); the client falls back to the same functions on
 * the truncated `args` when a summary is absent. Pure and dependency-free, so
 * both the Express server and the Vite client import it from `shared/`.
 */

/** Longest tool-call summary, the trailing `…` included. */
export const MAX_TOOL_SUMMARY = 120;

const EXA_PREFIX = "mcp__exa__";

/**
 * Exa MCP tools that fetch or crawl pages. Research-wise these are a read of
 * a known source, not a search — the status and the progress verb both say so.
 */
export function isFetchTool(toolName: string): boolean {
  if (!toolName.startsWith(EXA_PREFIX)) return false;
  return /fetch|crawl|contents?/.test(toolName.slice(EXA_PREFIX.length).toLowerCase());
}

/** One line, trimmed, capped at MAX_TOOL_SUMMARY; undefined when nothing is left. */
function clip(value: string): string | undefined {
  const line = value.replace(/\s+/g, " ").trim();
  if (line === "") return undefined;
  return line.length <= MAX_TOOL_SUMMARY ? line : line.slice(0, MAX_TOOL_SUMMARY - 1) + "…";
}

/** The host of an http(s) URL (`example.com`, `example.com:8080`); undefined otherwise. */
function urlHost(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value)) return undefined;
  try {
    return new URL(value).host;
  } catch {
    return undefined;
  }
}

/** The first URL string among `urls[0]` / `url`, when there is one. */
function firstUrl(record: Record<string, unknown>): string | undefined {
  if (Array.isArray(record.urls)) {
    const first = record.urls.find((entry): entry is string => typeof entry === "string");
    if (first !== undefined) return first;
  }
  return typeof record.url === "string" ? record.url : undefined;
}

/** The string value of `record[field]`, clipped; undefined when absent or blank. */
function clippedField(record: Record<string, unknown>, field: string): string | undefined {
  return typeof record[field] === "string" ? clip(record[field]) : undefined;
}

/**
 * A short, human-readable summary of what a tool call does, from its parsed
 * args: a fetch names the host of its first URL, a search its query, a
 * command the command, a file tool its path. Undefined when nothing in the
 * args names the call.
 */
export function summarizeToolArgs(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const record = args as Record<string, unknown>;
  const url = firstUrl(record);
  if (url !== undefined) {
    const host = urlHost(url);
    if (host !== undefined) return host;
  }
  for (const field of ["query", "command", "path"]) {
    const summary = clippedField(record, field);
    if (summary !== undefined) return summary;
  }
  return undefined;
}
