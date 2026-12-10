import { useState } from "react";
import type { ChatItem, UseChatResult } from "@/hooks/useChat";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, CircleXIcon, GaugeIcon } from "lucide-react";

/** Classes shared by a marker's icon and text; the `Marker` primitive supplies the muted base. */
const ERROR_LOOK = "text-destructive";
const SETTLED_LOOK = "opacity-60";

/**
 * How a marker row looks. Markers inherit a muted color from the `Marker`
 * primitive, which is right for progress — so a row that must not read as
 * progress (a failure, the run's usage report) overrides the color on its own
 * content and icon, never on the shared primitive.
 */
function markerLook(item: ChatItem): { icon: React.ReactNode; className: string } {
  switch (item.kind) {
    case "usage":
      // The cost line: full strength, with a gauge icon of its own.
      return { icon: <GaugeIcon />, className: "text-foreground" };
    case "error":
      // A failure never looks like progress.
      return { icon: <CircleAlertIcon />, className: ERROR_LOOK };
    case "tool":
      if (item.closed === "failed") return { icon: <CircleXIcon />, className: ERROR_LOOK };
      if (item.closed === "ok") return { icon: <CheckIcon />, className: SETTLED_LOOK };
      // Interrupted by the run ending: settled, but no check for work that
      // never finished.
      if (item.closed === "interrupted") return { icon: <ChevronRightIcon />, className: SETTLED_LOOK };
      return { icon: <ChevronRightIcon />, className: "" };
    default:
      return { icon: <ChevronRightIcon />, className: "" };
  }
}

/** One transcript row: user/assistant bubbles, marker lines for progress. */
function ChatRow({ item }: { item: ChatItem }) {
  if (item.role === "marker") {
    const look = markerLook(item);
    return (
      <MessageScrollerItem messageId={item.id}>
        <Marker>
          <MarkerIcon className={look.className}>{look.icon}</MarkerIcon>
          <MarkerContent className={look.className}>{item.text}</MarkerContent>
        </Marker>
      </MessageScrollerItem>
    );
  }

  const isUser = item.role === "user";
  return (
    <MessageScrollerItem messageId={item.id} scrollAnchor>
      <Message align={isUser ? "end" : "start"}>
        <MessageContent>
          <Bubble
            variant={isUser ? "default" : "secondary"}
            align={isUser ? "end" : "start"}
          >
            <BubbleContent>{item.text}</BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  );
}

/** The chat state slices ChatPanel renders; App owns the useChat hook. */
export interface ChatPanelProps {
  messages: ChatItem[];
  status: UseChatResult["status"];
  streaming: UseChatResult["streaming"];
  send: UseChatResult["send"];
}

/**
 * ChatPanel — left pane of the app shell.
 *
 * Presentation only: App owns the `useChat` state machine (streaming,
 * markers, memory files); this component renders the transcript through the
 * chat primitives and routes the composer. The input doubles as the steer
 * field while a run streams — `send` routes to `/api/steer` then, and a Badge
 * on the send button says so.
 */
export default function ChatPanel({ messages, status, streaming, send }: ChatPanelProps) {
  const [draft, setDraft] = useState("");

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = draft.trim();
    if (text === "") return;
    setDraft("");
    void send(text);
  }

  return (
    <section
      aria-labelledby="chat-panel-heading"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <h2 id="chat-panel-heading" className="text-sm font-semibold">
          Chat
        </h2>
        {status !== "idle" ? <Badge variant="outline">{status}</Badge> : null}
      </div>
      <MessageScrollerProvider defaultScrollPosition="end">
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport aria-label="Chat messages">
            <MessageScrollerContent>
              {messages.length === 0 ? (
                <p className="px-1 text-sm text-muted-foreground">
                  Ask a research question to begin.
                </p>
              ) : (
                messages.map((item) => <ChatRow key={item.id} item={item} />)
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <form className="flex items-center gap-2 border-t p-3" onSubmit={handleSubmit}>
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={
            streaming ? "Steer the running research…" : "Ask a research question…"
          }
          aria-label="Message"
        />
        <Button type="submit" disabled={draft.trim() === ""}>
          {streaming ? <Badge variant="secondary">steer</Badge> : null}
          Send
        </Button>
      </form>
    </section>
  );
}
