import ChatPanel from "@/components/ChatPanel";
import ReportPanel from "@/components/ReportPanel";
import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";

/**
 * App shell: header (title + session controls) above a two-pane layout —
 * ChatPanel on the left, ReportPanel on the right behind a Resizable divider.
 * Static scaffold only; live wiring (useChat, report rendering, history)
 * lands in Tasks 7-9.
 */
export default function App() {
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
            <ChatPanel />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel defaultSize="55%" minSize="20%">
            <ReportPanel />
          </ResizablePanel>
        </ResizablePanelGroup>
      </main>
    </div>
  );
}
