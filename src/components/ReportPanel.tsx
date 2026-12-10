import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import SourcesTable from "@/components/SourcesTable";
import { parseSources } from "@/lib/parse-sources";

// The react-markdown tree is the heaviest slice of the client bundle; the
// Report tab loads it on demand so the main chunk stays lean.
const ReportView = lazy(() => import("@/components/ReportView"));

/** The project artifacts this panel renders, one per tab. */
const ARTIFACTS = ["plan", "sources", "notes", "report"] as const;
type ArtifactName = (typeof ARTIFACTS)[number];
type ArtifactMap = Record<ArtifactName, string | null>;
type TabValue = ArtifactName;

/** Shared empty artifact map (a stable reference, safe for setArtifacts). */
const EMPTY_ARTIFACTS: ArtifactMap = { plan: null, sources: null, notes: null, report: null };

export interface ReportPanelProps {
  /** Active project slug, observed from memory events; null before any research. */
  activeSlug: string | null;
  /** Relative memory file paths from memory events, latest last. */
  memoryFiles: string[];
}

/**
 * Fetch one artifact via the memory file API. `null` for anything but a 200
 * with string content: 404 means the brain has not written it yet, and a
 * failed request must never crash the panel — the next memory event refetches.
 */
async function fetchArtifact(slug: string, name: ArtifactName): Promise<string | null> {
  const path = `projects/${slug}/${name}.md`;
  try {
    const response = await fetch(`/api/memory/file?path=${encodeURIComponent(path)}`);
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "content" in body) {
      const content = (body as { content: unknown }).content;
      if (typeof content === "string") return content;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * ReportPanel — right pane of the app shell.
 *
 * Tabs over the active project's artifacts (plan, sources, notes, report).
 * Artifacts are fetched on slug change and refetched whenever a memory event
 * touches them. The parsed sources table and the cited report view are the
 * content; clicking a report citation switches to the Sources tab and scrolls
 * the cited row into view once it mounts (Base UI unmounts inactive panels).
 */
export default function ReportPanel({ activeSlug, memoryFiles }: ReportPanelProps) {
  const [artifacts, setArtifacts] = useState<ArtifactMap>(EMPTY_ARTIFACTS);
  const [activeTab, setActiveTab] = useState<TabValue>("plan");
  /** Latest-issued fetch ticket per artifact: only the newest fetch may land. */
  const tickets = useRef<Record<ArtifactName, number>>({ plan: 0, sources: 0, notes: 0, report: 0 });
  /** Citation awaiting the Sources tab mount so its row can scroll into view. */
  const pendingCitation = useRef<number | null>(null);

  const load = useCallback((slug: string, names: readonly ArtifactName[]): void => {
    for (const name of names) {
      const ticket = ++tickets.current[name];
      void fetchArtifact(slug, name).then((content) => {
        if (tickets.current[name] !== ticket) return; // superseded by a newer fetch
        setArtifacts((previous) =>
          previous[name] === content ? previous : { ...previous, [name]: content },
        );
      });
    }
  }, []);

  // Slug change (including a first slug on mount): clear the previous
  // project's artifacts and fetch all four afresh.
  useEffect(() => {
    if (activeSlug === null) return;
    setArtifacts(EMPTY_ARTIFACTS);
    load(activeSlug, ARTIFACTS);
  }, [activeSlug, load]);

  // A memory event touching one of this project's artifacts: refetch the
  // touched ones (a notes.md write flips sources to "read", so both matter).
  useEffect(() => {
    if (activeSlug === null) return;
    const touched = ARTIFACTS.filter((name) =>
      memoryFiles.includes(`projects/${activeSlug}/${name}.md`),
    );
    if (touched.length > 0) load(activeSlug, touched);
  }, [activeSlug, memoryFiles, load]);

  const rows = useMemo(
    () => parseSources(artifacts.sources ?? "", artifacts.notes ?? ""),
    [artifacts.sources, artifacts.notes],
  );
  const citations = useMemo(() => rows.map((row) => row.n), [rows]);

  // Citation clicked in the report: remember it and switch tabs first…
  function handleCitation(n: number): void {
    pendingCitation.current = n;
    setActiveTab("sources");
  }

  // …then scroll the row into view after the Sources tab content has mounted.
  // Citations only render on the Report tab, so the tab always changes here.
  useEffect(() => {
    if (activeTab !== "sources" || pendingCitation.current === null) return;
    const n = pendingCitation.current;
    pendingCitation.current = null;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`source-row-${n}`)?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab]);

  if (activeSlug === null) {
    return (
      <section
        aria-labelledby="report-panel-heading"
        className="flex h-full min-h-0 flex-col"
      >
        <div className="border-b px-4 py-3">
          <h2 id="report-panel-heading" className="text-sm font-semibold">
            Report
          </h2>
        </div>
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="text-sm text-muted-foreground">
            Report artifacts appear once research begins.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="report-panel-heading"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <h2 id="report-panel-heading" className="text-sm font-semibold">
          Report
        </h2>
        <Badge variant="outline" className="font-mono text-xs">
          {activeSlug}
        </Badge>
      </div>
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as TabValue)}
        className="min-h-0 flex-1 gap-3 p-4"
      >
        <TabsList>
          <TabsTrigger value="plan">Plan</TabsTrigger>
          <TabsTrigger value="sources">Sources</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="report">Report</TabsTrigger>
        </TabsList>
        <TabsContent value="plan" className="min-h-0 flex-1 overflow-y-auto">
          {artifacts.plan === null ? (
            <EmptyNote>No plan yet.</EmptyNote>
          ) : (
            <ArtifactText text={artifacts.plan} />
          )}
        </TabsContent>
        <TabsContent value="sources" className="min-h-0 flex-1 overflow-y-auto">
          {rows.length === 0 ? (
            <EmptyNote>No sources yet.</EmptyNote>
          ) : (
            <SourcesTable rows={rows} />
          )}
        </TabsContent>
        <TabsContent value="notes" className="min-h-0 flex-1 overflow-y-auto">
          {artifacts.notes === null ? (
            <EmptyNote>No notes yet.</EmptyNote>
          ) : (
            <ArtifactText text={artifacts.notes} />
          )}
        </TabsContent>
        <TabsContent value="report" className="min-h-0 flex-1 overflow-y-auto">
          {artifacts.report === null ? (
            <EmptyNote>Report not written yet.</EmptyNote>
          ) : (
            <Suspense fallback={<EmptyNote>Loading report…</EmptyNote>}>
              <ReportView
                markdown={artifacts.report}
                citations={citations}
                onCitation={handleCitation}
              />
            </Suspense>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

/** Muted per-tab empty state while the brain has not written the artifact. */
function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

/** Plan/notes rendering: the artifact's raw text, line-wrapped. */
function ArtifactText({ text }: { text: string }) {
  return <div className="whitespace-pre-wrap text-sm leading-relaxed">{text}</div>;
}
