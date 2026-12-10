import { useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import type { PluggableList } from "unified";

/** Props per the controller ruling: markdown plus the citation context. */
export interface ReportViewProps {
  /** The report markdown, `[n]` citations inline. */
  markdown: string;
  /** Source row numbers that exist (SourcesTable rows); others render as plain text. */
  citations: number[];
  /** Invoked with `n` when a citation with a matching row is clicked. */
  onCitation: (n: number) => void;
}

/** Minimal structural types for the hast tree react-markdown hands rehype plugins. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Text inside these elements is never treated as a citation. */
const SKIPPED_TAGS = new Set(["a", "code", "pre"]);

/**
 * Rehype plugin: turn `[n]` citations in text into anchors
 * (`<a href="#source-row-<n>">[n]</a>`) for the row numbers in `citations`.
 * Unmatched `[n]` stays plain text (never a dead link). Code, preformatted
 * blocks, and existing links are left alone.
 */
function rehypeCitations(options: { citations: ReadonlySet<number> }): (tree: HastNode) => void {
  return (tree) => {
    splitCitationText(tree, options.citations);
  };
}

/** Recursively rewrite the text-node children of `node`. */
function splitCitationText(node: HastNode, citations: ReadonlySet<number>): void {
  if (node.children === undefined) return;
  const next: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      appendCitationSplits(child.value, next, citations);
    } else {
      if (
        !(child.type === "element" && child.tagName !== undefined && SKIPPED_TAGS.has(child.tagName))
      ) {
        splitCitationText(child, citations);
      }
      next.push(child);
    }
  }
  node.children = next;
}

/** Append the text `value` to `out`, replacing matched citations with anchors. */
function appendCitationSplits(value: string, out: HastNode[], citations: ReadonlySet<number>): void {
  const pattern = /\[(\d+)\]/g;
  let cursor = 0;
  let split = false;
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    const n = Number.parseInt(match[1], 10);
    if (!citations.has(n)) continue;
    split = true;
    if (match.index > cursor) {
      out.push({ type: "text", value: value.slice(cursor, match.index) });
    }
    out.push({
      type: "element",
      tagName: "a",
      properties: { href: `#source-row-${n}` },
      children: [{ type: "text", value: match[0] }],
    });
    cursor = match.index + match[0].length;
  }
  if (!split) {
    out.push({ type: "text", value });
    return;
  }
  if (cursor < value.length) out.push({ type: "text", value: value.slice(cursor) });
}

/** The `#source-row-<n>` href a citation anchor carries. */
const CITATION_HREF = /^#source-row-(\d+)$/;

/**
 * Component overrides: citation anchors route clicks to `onCitation`; real
 * links open in a new tab; everything else is styling on the semantic
 * elements react-markdown emits (Tailwind preflight un-styles them).
 */
function reportComponents(onCitation: (n: number) => void): Components {
  return {
    a: ({ href, children, ...rest }) => {
      const citation = typeof href === "string" ? CITATION_HREF.exec(href) : null;
      if (citation !== null) {
        const n = Number.parseInt(citation[1], 10);
        return (
          <a
            {...rest}
            href={href}
            className="cursor-pointer font-medium text-primary underline decoration-dotted underline-offset-4"
            onClick={(event) => {
              // The row lives behind the Sources tab: the panel switches to
              // it and scrolls, so native hash navigation is intercepted.
              event.preventDefault();
              onCitation(n);
            }}
          >
            {children}
          </a>
        );
      }
      return (
        <a
          {...rest}
          href={href}
          target="_blank"
          rel="noreferrer"
          className="text-primary underline underline-offset-4"
        >
          {children}
        </a>
      );
    },
    h1: (props) => <h1 className="text-lg font-semibold" {...props} />,
    h2: (props) => <h2 className="text-base font-semibold" {...props} />,
    h3: (props) => <h3 className="text-sm font-semibold" {...props} />,
    h4: (props) => <h4 className="text-sm font-semibold" {...props} />,
    h5: (props) => <h5 className="text-sm font-semibold" {...props} />,
    h6: (props) => <h6 className="text-sm font-semibold" {...props} />,
    ul: (props) => <ul className="list-disc space-y-1 ps-5" {...props} />,
    ol: (props) => <ol className="list-decimal space-y-1 ps-5" {...props} />,
    blockquote: (props) => (
      <blockquote className="border-s-2 border-border ps-3 text-muted-foreground" {...props} />
    ),
    code: (props) => <code className="font-mono text-xs" {...props} />,
    pre: (props) => (
      <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs" {...props} />
    ),
    table: (props) => <table className="w-full" {...props} />,
    th: (props) => <th className="border-b py-1.5 pr-4 text-left font-medium" {...props} />,
    td: (props) => <td className="border-b py-1.5 pr-4 align-top" {...props} />,
    hr: (props) => <hr className="my-4" {...props} />,
  };
}

/**
 * ReportView — the Report tab of the report panel.
 *
 * Presentation only: renders the markdown and turns `[n]` citations for
 * existing rows into anchors. No fetching, no row knowledge beyond the
 * numbers it is given, no DOM scrolling — the panel owns all of that.
 */
export default function ReportView({ markdown, citations, onCitation }: ReportViewProps) {
  const citationSet = useMemo(() => new Set(citations), [citations]);
  const rehypePlugins = useMemo<PluggableList>(
    () => [[rehypeCitations, { citations: citationSet }]],
    [citationSet],
  );
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      <Markdown rehypePlugins={rehypePlugins} components={reportComponents(onCitation)}>
        {markdown}
      </Markdown>
    </div>
  );
}
