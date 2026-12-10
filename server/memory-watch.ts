import { watch, type FSWatcher } from "node:fs";
import path from "node:path";

/**
 * Watch the memory directory and report changed files to `cb`.
 *
 * - Recursive `fs.watch`, so writes in any subdirectory (projects/…, uploads/)
 *   are seen.
 * - 300 ms debounce per file: the OS commonly reports one write as both an
 *   add and a change (or as several events), which must collapse into one
 *   callback. Both add and change events count — only duplicates are merged.
 * - `cb` receives the POSIX-relative path (forward slashes) measured from the
 *   memory dir root, e.g. `projects/deep-research/index.json`.
 * - Watcher noise is ignored: null filenames, events on the root dir itself
 *   (macOS FSEvents reports those as the root's own basename), and anything
 *   resolving outside the watched root.
 * - The returned function unsubscribes (closes the watcher, clears pending
 *   timers) and is idempotent.
 *
 * fs.watch errors (memory dir removed, platform quirks) stop the watcher —
 * logged with a warning, since an unhandled 'error' event would crash the
 * server and silent degradation hides real problems.
 */

/** Debounce window in ms; repeated events for one file collapse into one callback. */
const DEBOUNCE_MS = 300;

export function watchMemory(memoryDir: string, cb: (relFile: string) => void): () => void {
  const root = path.resolve(memoryDir);
  const pending = new Map<string, NodeJS.Timeout>();
  let closed = false;
  let watcher: FSWatcher | undefined;

  try {
    watcher = watch(memoryDir, { recursive: true }, (_eventType, filename) => {
      if (closed || watcher === undefined) return;
      const relFile = toRelative(root, filename);
      if (relFile === undefined) return; // noise: no filename, root event, or outside the root
      const previous = pending.get(relFile);
      if (previous !== undefined) clearTimeout(previous);
      pending.set(
        relFile,
        setTimeout(() => {
          pending.delete(relFile);
          if (!closed) cb(relFile);
        }, DEBOUNCE_MS),
      );
    });
  } catch {
    // The memory dir does not exist (yet): nothing to watch. The app creates
    // it at scaffold time, so no auto-retry is needed — but silent degradation
    // stays observable.
    console.warn(`[memory-watch] directory not found, not watching: ${memoryDir}`);
    return () => {};
  }

  watcher.on("error", (error) => {
    // The watcher is dead (memory dir removed, platform quirk): events stop
    // silently — say so before stopping.
    console.warn("[memory-watch] watch failed permanently, stopping:", error);
    stop();
  });

  function stop(): void {
    if (closed) return;
    closed = true;
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
    watcher?.close();
  }

  return stop;
}

/**
 * Normalize a watcher filename to a POSIX-relative path from `root`, or
 * undefined for noise (null filename, the root dir itself, anything at or
 * escaping the root). Backslashes (Windows) become forward slashes.
 *
 * An event on the watched root itself arrives as the root's basename (e.g.
 * watching a freshly created dir); a genuine memory file will never share
 * that name (index.json, facts.json, projects/…, uploads/…).
 */
function toRelative(root: string, filename: string | null): string | undefined {
  if (typeof filename !== "string") return undefined;
  if (filename === path.basename(root)) return undefined;
  const candidate = path.isAbsolute(filename) ? path.relative(root, filename) : filename;
  const segments = candidate.split(/[\\/]+/).filter((segment) => segment.length > 0);
  if (segments.includes("..")) return undefined;
  if (segments.length === 0) return undefined; // event on the watched root itself
  return segments.join("/");
}
