import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import ChatPanel from "@/components/ChatPanel";
import type { ProjectEntry } from "@/hooks/useProjects";
import ReportPanel from "@/components/ReportPanel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useChat } from "@/hooks/useChat";
import { useProjects } from "@/hooks/useProjects";

// The history palette (cmdk + its dialog) is only needed once it opens. Like
// the report view, it loads on demand so the main chunk stays lean.
const HistoryCommand = lazy(() => import("@/components/HistoryCommand"));

/**
 * POST /api/session/reset — true only when the server confirms `{ok:true}`.
 * A failed reset (network error, non-2xx, `{ok:false}`) is reported as
 * false so the callers can leave the client state untouched.
 */
async function requestSessionReset(): Promise<boolean> {
  try {
    const response = await fetch("/api/session/reset", { method: "POST" });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return (
      typeof body === "object" &&
      body !== null &&
      (body as { ok?: unknown }).ok === true
    );
  } catch {
    return false;
  }
}

/** The `projects/<slug>/` prefix of a memory event path, if it names a project. */
function projectSlugOf(file: string): string | null {
  const match = /^projects\/([^/]+)\//.exec(file);
  return match === null ? null : match[1];
}

/**
 * App shell: header (title + session controls) above a two-pane layout —
 * ChatPanel on the left, ReportPanel on the right behind a Resizable divider.
 *
 * App owns the flows: the useChat state machine, the useProjects list, the
 * history palette (⌘K / the History button), the New-research confirm, and
 * the Reset-session button. The active project slug cannot be predicted by
 * the client, it is observed: the LATEST `projects/<slug>/` path in
 * `chat.memoryFiles` wins (a genuinely new topic mid-session moves the
 * report panel), and a history pick overrides that derivation until a newer
 * project memory event arrives.
 */
export default function App() {
  const chat = useChat();
  const { projects, reload: reloadProjects } = useProjects();

  /** Palette open state — ⌘K / Ctrl-K and the History button set it. */
  const [historyOpen, setHistoryOpen] = useState(false);
  /** The palette mounts on first open and then stays mounted, so closing it
   * can hand focus back to the trigger the way a mounted dialog does. */
  const [paletteMounted, setPaletteMounted] = useState(false);
  /** New-research confirm dialog open state. */
  const [confirmingNew, setConfirmingNew] = useState(false);
  /** A history pick: the slug to show plus the memory-event count at pick
   * time. The pick holds until a project event arrives that is NEWER than
   * the pick (unrelated writes, e.g. facts.json, must not steal the panel). */
  const [picked, setPicked] = useState<{ slug: string; at: number } | null>(null);

  // Derivation: scan memoryFiles back-to-front, the latest project wins.
  const derivedSlug = useMemo(() => {
    for (let i = chat.memoryFiles.length - 1; i >= 0; i--) {
      const slug = projectSlugOf(chat.memoryFiles[i]);
      if (slug !== null) return slug;
    }
    return null;
  }, [chat.memoryFiles]);

  // Index of the last memory event that names a project (−1 before any).
  const lastProjectEvent = useMemo(() => {
    let last = -1;
    chat.memoryFiles.forEach((file, index) => {
      if (projectSlugOf(file) !== null) last = index;
    });
    return last;
  }, [chat.memoryFiles]);

  // A pick overrides derivation until a newer project event arrives;
  // otherwise (and once it does) the latest observed slug wins.
  const activeSlug =
    picked !== null && lastProjectEvent < picked.at ? picked.slug : derivedSlug;

  function toggleHistory(): void {
    setPaletteMounted(true);
    setHistoryOpen((open) => !open);
  }

  // ⌘K (macOS) / Ctrl-K toggles the history palette.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteMounted(true);
        setHistoryOpen((open) => !open);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // The project index changes whenever a memory event touches an index.json
  // (the root list, or a project-local one): refresh the palette's data.
  const indexEvents = useMemo(
    () =>
      chat.memoryFiles.filter(
        (file) => file === "index.json" || file.endsWith("/index.json"),
      ).length,
    [chat.memoryFiles],
  );
  useEffect(() => {
    if (indexEvents > 0) void reloadProjects();
  }, [indexEvents, reloadProjects]);

  /** Picking a project: make it active (ReportPanel loads its artifacts) and
   * resume it — the message the brain recognizes as a continuation request. */
  function handlePick(project: ProjectEntry): void {
    setHistoryOpen(false);
    setPicked({ slug: project.slug, at: chat.memoryFiles.length });
    void chat.send(
      `Resume project ${project.slug}: continue from where it left off.`,
    );
  }

  /** New research, confirmed: reset the agent session and, on the server's
   * `{ok:true}`, clear the chat and the project view for a fresh start. */
  async function handleConfirmNew(): Promise<void> {
    setConfirmingNew(false);
    if (await requestSessionReset()) {
      chat.clear();
      setPicked(null);
    }
  }

  /** Reset session: the same endpoint, but the chat and the project view
   * stay exactly as they are (this is also the mid-run reset path). */
  async function handleResetSession(): Promise<void> {
    await requestSessionReset();
  }

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 border-b px-4 py-3">
        <h1 className="text-base font-semibold">Deep Research</h1>
        <div className="flex items-center gap-2">
          <AlertDialog open={confirmingNew} onOpenChange={setConfirmingNew}>
            <AlertDialogTrigger
              render={
                <Button size="sm" disabled={chat.streaming}>
                  New research
                </Button>
              }
            />
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Start new research?</AlertDialogTitle>
                <AlertDialogDescription>
                  This resets the agent session and clears this conversation.
                  Projects on disk are kept — pick one up again from History.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => void handleConfirmNew()}>
                  Start new research
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button variant="outline" size="sm" onClick={toggleHistory}>
            History
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleResetSession()}
          >
            Reset session
          </Button>
        </div>
      </header>
      <main className="min-h-0 flex-1">
        <ResizablePanelGroup orientation="horizontal" className="h-full">
          <ResizablePanel defaultSize="45%" minSize="20%">
            <ChatPanel
              messages={chat.messages}
              status={chat.status}
              streaming={chat.streaming}
              send={chat.send}
            />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel defaultSize="55%" minSize="20%">
            <ReportPanel activeSlug={activeSlug} memoryFiles={chat.memoryFiles} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </main>
      {paletteMounted ? (
        <Suspense fallback={null}>
          <HistoryCommand
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            projects={projects}
            onPick={handlePick}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
