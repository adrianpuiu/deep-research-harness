import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SourceRow } from "@/lib/parse-sources";

/** Badge variant per status: read is primary, queued muted, skipped destructive. */
const STATUS_VARIANT: Record<SourceRow["status"], "default" | "secondary" | "destructive"> = {
  read: "default",
  queued: "secondary",
  skipped: "destructive",
};

/**
 * SourcesTable — the Sources tab of the report panel.
 *
 * Presentation only: rows arrive parsed (parseSources). Each row carries the
 * `source-row-<n>` id that report citations anchor to.
 */
export default function SourcesTable({ rows }: { rows: SourceRow[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-10">#</TableHead>
          <TableHead>Source</TableHead>
          <TableHead>Note</TableHead>
          <TableHead className="w-24">Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.n} id={`source-row-${row.n}`}>
            <TableCell className="text-muted-foreground">{row.n}</TableCell>
            <TableCell className="whitespace-normal">
              <a
                href={row.url}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-primary underline underline-offset-4"
              >
                {row.title}
              </a>
              <div className="max-w-80 truncate font-mono text-xs text-muted-foreground">
                {row.url}
              </div>
            </TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">
              {row.note}
            </TableCell>
            <TableCell>
              <Badge variant={STATUS_VARIANT[row.status]}>{row.status}</Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
