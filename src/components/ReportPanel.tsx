/**
 * ReportPanel — right pane of the app shell.
 *
 * Static placeholder for now: the props interface (report content, sources,
 * memory files) and the rendered report tabs arrive in Task 8.
 */
export default function ReportPanel() {
  return (
    <section
      aria-labelledby="report-panel-heading"
      className="flex h-full flex-col"
    >
      <div className="border-b px-4 py-3">
        <h2 id="report-panel-heading" className="text-sm font-semibold">
          Report
        </h2>
      </div>
      <div className="flex flex-1 items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">
          Report panel placeholder.
        </p>
      </div>
    </section>
  );
}
