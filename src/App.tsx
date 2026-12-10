import { useMemo } from "react";
import ChatPanel from "@/components/ChatPanel";
import ReportPanel from "@/components/ReportPanel";
import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useChat } from "@/hooks/useChat";

/**
 * App shell: header (title + session controls) above a two-pane layout —
 * ChatPanel on the left, ReportPanel on the right behind a Resizable divider.
 *
 * App owns the useChat state machine and hands each panel the slices it
 * renders. The active project slug is derived here: the client cannot
 * predict the brain's slug, it observes it — the first memory event under
 * `projects/<slug>/` pins the active project.
 */
export default function App() {
  const chat = useChat();

  const activeSlug = useMemo(() => {
    for (const file of chat.memoryFiles) {
      const match = /^projects\/([^/]+)\//.exec(file);
      if (match !== null) return match[1];
    }
    return null;
  }, [chat.memoryFiles]);

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 border-b px-4 py-3">
        <h1 className="text-base font-semibold">Deep Research</h1>
        <div className="flex items-center gap-2">
          <Button size="sm">New research</Button>
          <Button variant="outline" size="sm">
            History
          </Button>
          <Button variant="outline" size="sm">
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
    </div>
  );
}
