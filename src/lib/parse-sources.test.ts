import { describe, expect, it } from "vitest";
import { parseSources } from "./parse-sources";

// sources.md line format: `[n] URL — title — note` — em dashes (U+2014),
// single spaces around them. A note-less line is valid. notes.md lines start
// with the matching `[n]`. The bottom of sources.md holds the failed-query
// trail (non-`[n]` lines the parser must skip, never throw on).

describe("parseSources", () => {
  it("parses well-formed rows, splitting title/note on the first em dash", () => {
    const sourcesMd = [
      "[1] https://example.com/alpha — Alpha Paper — primary source on alphas",
      "[2] https://example.com/beta — Beta — official docs",
      "[3] https://example.com/gamma — Just A Title",
    ].join("\n");

    expect(parseSources(sourcesMd, "")).toEqual([
      {
        n: 1,
        url: "https://example.com/alpha",
        title: "Alpha Paper",
        note: "primary source on alphas",
        status: "queued",
      },
      {
        n: 2,
        url: "https://example.com/beta",
        title: "Beta",
        note: "official docs",
        status: "queued",
      },
      // A line without a note segment is valid: title only, empty note.
      {
        n: 3,
        url: "https://example.com/gamma",
        title: "Just A Title",
        note: "",
        status: "queued",
      },
    ]);
  });

  it("derives status: skipped when the note says so, read when notes.md cites [n], else queued", () => {
    const sourcesMd = [
      "[1] https://example.com/a — A — relevant",
      "[2] https://example.com/b — B — ⏭ skipped: paywalled",
      "[3] https://example.com/c — C — dead link, skipped for now",
      "[4] https://example.com/d — D — candidate source",
    ].join("\n");
    const notesMd = "[1] some quote — a claim\n[2] another quote — a claim";

    const statuses = parseSources(sourcesMd, notesMd).map((row) => row.status);

    // [2] appears in notes.md but its note marks it skipped: skipped wins.
    expect(statuses).toEqual(["read", "skipped", "skipped", "queued"]);
  });

  it("ignores malformed [n] lines", () => {
    const sourcesMd = [
      "[x] https://example.com/bad — Not Numeric",
      "[1]https://example.com/no-space — Missing Space",
      "mid-line [2] https://example.com/mid — Not Anchored",
      "[3] https://example.com/no-remainder — ",
      "",
    ].join("\n");

    expect(parseSources(sourcesMd, "")).toEqual([]);
  });

  it("ignores the non-[n] query-trail lines at the bottom of sources.md", () => {
    const sourcesMd = [
      "[1] https://example.com/alpha — Alpha Paper — primary source on alphas",
      'no results: "agent harness architecture"',
      '— searched "pi sdk" (0 useful results)',
    ].join("\n");

    const rows = parseSources(sourcesMd, "");

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ n: 1, url: "https://example.com/alpha" });
  });
});
