/**
 * ChatPanel — left pane of the app shell.
 *
 * Static placeholder for now: the props interface (messages, status, send /
 * steer handlers) and the live message list arrive in Task 7.
 */
export default function ChatPanel() {
  return (
    <section
      aria-labelledby="chat-panel-heading"
      className="flex h-full flex-col"
    >
      <div className="border-b px-4 py-3">
        <h2 id="chat-panel-heading" className="text-sm font-semibold">
          Chat
        </h2>
      </div>
      <div className="flex flex-1 items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">Chat panel placeholder.</p>
      </div>
    </section>
  );
}
