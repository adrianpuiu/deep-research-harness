import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchMemory } from "./memory-watch.js";

/**
 * Watcher tests use real fs.watch on a temp dir (the watcher's own noise —
 * duplicate add/change pairs for one write — must be collapsed by the
 * debounce, so a real filesystem is the only honest oracle). Timers are real:
 * the debounce window is 300 ms.
 */

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll until `condition` holds; fails the test instead of hanging forever. */
async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await delay(20);
  }
}

/**
 * macOS FSEvents delivers events for writes that happened just before the
 * watcher started (e.g. the temp dir creation itself). Settling first keeps
 * the watcher's input to only the writes the test performs.
 */
async function settle(): Promise<void> {
  await delay(400);
}

describe("watchMemory", () => {
  const tempDirs: string[] = [];
  const unsubscribers: Array<() => void> = [];

  afterEach(async () => {
    for (const stop of unsubscribers.splice(0)) stop();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "memory-watch-"));
    tempDirs.push(dir);
    return dir;
  }

  it("emits the POSIX-relative path (from the memory dir root) for a file written inside it", async () => {
    const dir = await makeTempDir();
    // Subdirs exist before watching so only the file write is observed.
    await mkdir(join(dir, "projects", "x"), { recursive: true });
    await settle();
    const seen: string[] = [];
    unsubscribers.push(watchMemory(dir, (relFile) => seen.push(relFile)));

    await writeFile(join(dir, "projects", "x", "a.md"), "# a");
    await waitFor(() => seen.length > 0);

    // One write must produce exactly one callback (duplicate add/change
    // noise for the same file collapses into one event).
    expect(seen).toEqual(["projects/x/a.md"]);
  });

  it("debounces: several rapid writes to the same file emit one event", async () => {
    const dir = await makeTempDir();
    await settle();
    const seen: string[] = [];
    unsubscribers.push(watchMemory(dir, (relFile) => seen.push(relFile)));

    const file = join(dir, "a.md");
    await writeFile(file, "one");
    await delay(50); // still inside the debounce window
    await writeFile(file, "two");
    await waitFor(() => seen.length > 0);

    expect(seen).toEqual(["a.md"]);
    // No second event once the window has fully elapsed.
    await delay(400);
    expect(seen).toEqual(["a.md"]);
  });

  it("add and change both count: a later modification emits again", async () => {
    const dir = await makeTempDir();
    await settle();
    const seen: string[] = [];
    unsubscribers.push(watchMemory(dir, (relFile) => seen.push(relFile)));

    const file = join(dir, "a.md");
    await writeFile(file, "one");
    await waitFor(() => seen.length === 1);

    await delay(50); // past the first debounce flush
    await writeFile(file, "two");
    await waitFor(() => seen.length === 2);

    expect(seen).toEqual(["a.md", "a.md"]);
  });

  it("unsubscribing stops event delivery", async () => {
    const dir = await makeTempDir();
    await settle();
    const seen: string[] = [];
    const stop = watchMemory(dir, (relFile) => seen.push(relFile));

    await writeFile(join(dir, "a.md"), "one");
    await waitFor(() => seen.length === 1);
    stop();

    await writeFile(join(dir, "b.md"), "two");
    await delay(400);
    expect(seen).toEqual(["a.md"]);
    stop(); // idempotent
  });
});
