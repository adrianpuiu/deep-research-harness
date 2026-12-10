/**
 * Parse `sources.md` into rows for the report panel's sources table.
 *
 * Line format (brain.md, em dash U+2014 with single spaces):
 * `[n] URL — title — note`
 * A note-less line is valid. The bottom of sources.md carries the
 * failed-query trail — non-`[n]` lines — which is skipped here, never thrown
 * on: the parser tolerates whatever the brain writes.
 */

/** One sources.md row, enriched with a derived read status. */
export interface SourceRow {
  n: number;
  url: string;
  title: string;
  note: string;
  status: "queued" | "read" | "skipped";
}

/** `[n] URL — remainder` with the literal em dash and single spaces. */
const SOURCE_LINE = /^\[(\d+)\] (\S+) — (.+)$/;
/** Title/note separator: the first ` — ` in the remainder. */
const NOTE_SEPARATOR = " — ";

/**
 * Parse the sources rows out of `sourcesMd`, deriving each status:
 * `skipped` when the note contains `⏭` or `skipped`; else `read` when
 * notes.md carries a line for the same `[n]`; else `queued`.
 */
export function parseSources(sourcesMd: string, notesMd: string): SourceRow[] {
  const rows: SourceRow[] = [];
  for (const line of sourcesMd.split(/\r?\n/)) {
    const match = SOURCE_LINE.exec(line);
    if (match === null) continue; // malformed line or query-trail line: skipped
    const n = Number.parseInt(match[1], 10);
    const url = match[2];
    const remainder = match[3];
    const separatorAt = remainder.indexOf(NOTE_SEPARATOR);
    const title = separatorAt === -1 ? remainder : remainder.slice(0, separatorAt);
    const note = separatorAt === -1 ? "" : remainder.slice(separatorAt + NOTE_SEPARATOR.length);
    rows.push({ n, url, title, note, status: statusOf(n, note, notesMd) });
  }
  return rows;
}

/** Status derivation, in binding-ruling order: skipped beats read beats queued. */
function statusOf(n: number, note: string, notesMd: string): SourceRow["status"] {
  if (note.includes("⏭") || note.includes("skipped")) return "skipped";
  if (notesMd.includes(`[${n}]`)) return "read";
  return "queued";
}
