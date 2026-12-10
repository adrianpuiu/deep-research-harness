import { useCallback, useEffect, useState } from "react";

/**
 * One project row from `memory/index.json`. The brain writes
 * `{ slug, title, question, created, updated, status }`; extra fields from
 * future index revisions are tolerated (they ride along, untyped).
 */
export interface ProjectEntry {
  slug: string;
  title: string;
  question?: string;
  created?: string;
  updated?: string;
  status?: string;
}

/** A well-formed entry: non-empty string `slug` and `title`. */
function isProjectEntry(value: unknown): value is ProjectEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as { slug?: unknown; title?: unknown };
  return (
    typeof entry.slug === "string" &&
    entry.slug.length > 0 &&
    typeof entry.title === "string" &&
    entry.title.length > 0
  );
}

/**
 * The research project list, from `GET /api/memory/index`.
 *
 * `reload()` re-fetches (App calls it when a memory event touches an
 * `index.json`); the hook itself loads once on mount. A failed reload keeps
 * the previous list — a dead index must not wipe the history the user can
 * still pick from.
 */
export function useProjects(): { projects: ProjectEntry[]; reload(): Promise<void> } {
  const [projects, setProjects] = useState<ProjectEntry[]>([]);

  const reload = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch("/api/memory/index");
      if (!response.ok) return;
      const body: unknown = await response.json();
      if (!Array.isArray(body)) return;
      setProjects(body.filter(isProjectEntry));
    } catch {
      // Network or parse failure: keep the last good list.
    }
  }, []);

  // Load once on mount (an idempotent GET — StrictMode's double-mount is fine).
  useEffect(() => {
    void reload();
  }, [reload]);

  return { projects, reload };
}
