import type { AgentSession, PromptOptions } from "@earendil-works/pi-coding-agent";
import type { SseEvent, UsageReport } from "../shared/sse-events.js";
import { formatUsageLine } from "../shared/usage-format.js";
import {
  computeUsage,
  inferStatusFromTool,
  sessionEventToSse,
  type RawSessionEvent,
  type RawToolExecutionStartEvent,
  type UsageFields,
} from "./agent-events.js";

/**
 * The session seam: everything the app's run orchestration needs from a pi
 * session, expressed structurally so `ResearchAgent` is testable without real
 * auth/model. `createRealSession` produces the real SDK-backed instance.
 */
export interface AgentLike {
  subscribe(listener: (event: RawSessionEvent) => void): () => void;
  prompt(text: string, options?: { images?: unknown[] }): Promise<void>;
  steer(text: string): Promise<unknown>;
  dispose(): void;
  messages: Array<{ role: string; usage?: UsageFields }>;
}

/**
 * The pi SDK's per-response usage fields. Declared structurally (instead of
 * importing the SDK type) so this module's tests stay SDK-free; the SDK's
 * `Usage` — `{ input, output, cacheRead, cacheWrite, … }` — is assignable to
 * it, and `adaptSession` renames the fields into `UsageFields`.
 */
interface SdkUsage {
  input: number;
  output: number;
  cacheRead: number;
}

/** Narrow a raw session event to `tool_execution_start` (the loose union needs a guard). */
function isToolExecutionStart(event: RawSessionEvent): event is RawToolExecutionStartEvent {
  return event.type === "tool_execution_start" && typeof event.toolName === "string";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Orchestration for one conversation at a time:
 *
 * - `prompt` runs strictly one at a time through a promise-chain queue, so
 *   concurrent requests never interleave events into the wrong stream.
 * - While a run is active it subscribes to the session, maps raw events with
 *   Task 3's pure functions, and infers the coarse status per tool event.
 * - Every run ends with `status idle` and `done` (the server-computed usage
 *   report) — even when the underlying prompt throws, in which case an
 *   `error` event precedes them and `prompt` still resolves, never rejects.
 *   The same usage line the client renders is logged here, so a run's cost
 *   is on the server log even when nobody was watching the stream.
 */
export class ResearchAgent {
  private readonly sessionFactory: () => Promise<AgentLike>;
  /** Tail of the prompt queue; each prompt waits for the previous run to settle. */
  private queueTail: Promise<unknown> = Promise.resolve();
  private cachedSession: AgentLike | undefined;
  private sessionPromise: Promise<AgentLike> | undefined;
  /** Bumped by `reset()` so a session still being created is not cached afterwards. */
  private generation = 0;

  constructor(opts: { sessionFactory: () => Promise<AgentLike> }) {
    this.sessionFactory = opts.sessionFactory;
  }

  /** Queue a research prompt. Events stream through `send`; resolves with the run's usage report. */
  prompt(text: string, send: (event: SseEvent) => void): Promise<UsageReport> {
    const run = this.queueTail.then(() => this.runPrompt(text, send));
    // Advance the queue tail past failures so one bad run cannot poison it;
    // `run` itself is returned untouched for the caller to await.
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Steer the active run (only meaningful while one is in flight). Bypasses the prompt queue. */
  async steer(text: string): Promise<void> {
    const session = await this.acquireSession();
    await session.steer(text);
  }

  /**
   * Dispose the current session and drop it, so the next prompt creates a
   * fresh one. A run in flight ends with the disposal (the SDK's `dispose()`
   * aborts it); a session still being created is disposed on arrival and the
   * run waiting for it ends with an error (see `acquireSession`).
   */
  async reset(): Promise<void> {
    this.generation++;
    const session = this.cachedSession;
    this.cachedSession = undefined;
    this.sessionPromise = undefined;
    session?.dispose();
  }

  /** The shared session, created on first use; concurrent callers get the same one. */
  private acquireSession(): Promise<AgentLike> {
    if (this.cachedSession) return Promise.resolve(this.cachedSession);
    if (!this.sessionPromise) {
      const generation = this.generation;
      this.sessionPromise = this.sessionFactory().then(
        (session) => {
          this.sessionPromise = undefined;
          if (generation !== this.generation) {
            // A reset landed while this session was being created: it is not
            // wanted, so dispose it — and do not hand it to the run that
            // asked for it. That run belongs to the session the user just
            // reset; prompting the disposed one runs it with every event
            // lost (observed live). It ends here with an error instead; the
            // next prompt creates a fresh session.
            session.dispose();
            throw new Error("the session was reset before this run could start — send the prompt again");
          }
          this.cachedSession = session;
          return session;
        },
        (error) => {
          this.sessionPromise = undefined;
          throw error;
        },
      );
    }
    return this.sessionPromise;
  }

  private async runPrompt(text: string, send: (event: SseEvent) => void): Promise<UsageReport> {
    let toolCalls = 0;
    let startCount = 0;
    let session: AgentLike | undefined;
    let usage: UsageReport = computeUsage([], 0);
    // A dead SSE stream must not kill the run: the run still completes and
    // the usage report is still returned to the caller.
    const safeSend = (event: SseEvent): void => {
      try {
        send(event);
      } catch (error) {
        // Swallow: the route layer owns stream lifecycle (Task 5). A dead
        // SSE stream must not kill the run — but it stays visible.
        console.warn("[agent] send failed (stream dead?), continuing run:", errorMessage(error));
      }
    };
    try {
      safeSend({ type: "status", state: "thinking" });
      session = await this.acquireSession();
      // Snapshot the transcript so only messages appended by this run count.
      startCount = session.messages.length;
      const unsubscribe = session.subscribe((event) => {
        for (const sse of sessionEventToSse(event)) safeSend(sse);
        if (isToolExecutionStart(event)) {
          toolCalls++;
          safeSend({ type: "status", state: inferStatusFromTool(event.toolName) });
        }
      });
      try {
        await session.prompt(text);
      } finally {
        unsubscribe();
      }
      usage = usageSince(session, startCount, toolCalls);
    } catch (error) {
      safeSend({ type: "error", message: errorMessage(error) });
      // Report what the run managed before failing.
      usage = usageSince(session, startCount, toolCalls);
    } finally {
      safeSend({ type: "status", state: "idle" });
      safeSend({ type: "done", usage });
      console.log(`[agent] ${formatUsageLine(usage)}`);
    }
    return usage;
  }
}

/** Usage of the assistant messages appended after `startCount`; never throws. */
function usageSince(session: AgentLike | undefined, startCount: number, toolCalls: number): UsageReport {
  if (session === undefined) return computeUsage([], toolCalls);
  try {
    // One usage entry per appended assistant response: each is one model call.
    const usagePerCall = session.messages
      .slice(startCount)
      .filter((message) => message.role === "assistant")
      .map((message) => message.usage ?? {});
    return computeUsage(usagePerCall, toolCalls);
  } catch {
    return computeUsage([], toolCalls);
  }
}

/**
 * Real pi SDK session for the research agent home. Thin adapter: all
 * orchestration lives in `ResearchAgent`; this only wires resources (skills,
 * brain, MCP) and renames usage fields. The SDK is imported dynamically so
 * importing this module does not load it (unit tests stay SDK-free).
 *
 * Not unit-tested: it needs real auth/model/MCP from the host machine's pi
 * config — Task 10's E2E exercises it. Wiring follows the SDK's
 * `examples/sdk/14-codemode-mcp.ts` reference.
 */
export async function createRealSession(agentHome: string): Promise<AgentLike> {
  const {
    createAgentSession,
    createCodemodeExtension,
    createMcpExtension,
    createToolSearchExtension,
    DefaultResourceLoader,
    getAgentDir,
    SessionManager,
    SettingsManager,
  } = await import("@earendil-works/pi-coding-agent");

  // agentHome carries AGENTS.md, the brain, skills, and memory/; MCP servers
  // come from the host machine's global pi config (agentDir).
  const resourceLoader = new DefaultResourceLoader({
    cwd: agentHome,
    agentDir: getAgentDir(),
    extensionFactories: [
      createMcpExtension(),
      createCodemodeExtension({ mode: "on" }),
      createToolSearchExtension(),
    ],
  });
  await resourceLoader.reload();

  const settingsManager = SettingsManager.create(agentHome);
  // `+name` adds to the configured default tools instead of replacing them.
  settingsManager.applyOverrides({ defaultTools: ["+codemode", "+tool_search"] });

  const { session } = await createAgentSession({
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(),
    cwd: agentHome,
  });

  // Emits session_start, which connects the MCP servers in the background.
  await session.bindExtensions({});

  return adaptSession(session);
}

/**
 * Forward the SDK session as `AgentLike`. The SDK's events are structurally
 * compatible with `RawSessionEvent` (verified against the real
 * `AgentSessionEvent` union); only usage field names differ, so they are
 * renamed here: `input`→`inputTokens`, `output`→`outputTokens`,
 * `cacheRead`→`cacheReadInputTokens`.
 */
function adaptSession(session: AgentSession): AgentLike {
  return {
    // SDK `AgentSessionEvent` is structurally assignable to `RawSessionEvent`.
    subscribe: (listener) => session.subscribe((event) => listener(event)),
    // AgentLike accepts `images?: unknown[]`; the SDK types them as ImageContent[].
    prompt: (text, options) => session.prompt(text, options as PromptOptions | undefined),
    steer: (text) => session.steer(text),
    dispose: () => session.dispose(),
    // Live view: ResearchAgent snapshots the length before each run.
    get messages() {
      return session.messages.map(
        (message: { role: string; usage?: SdkUsage }): { role: string; usage?: UsageFields } => {
          // Only assistant responses carry model-call usage; a tool result's
          // own usage is tool-side and must not be counted as a model call.
          if (message.role !== "assistant" || message.usage === undefined) return { role: message.role };
          const { input, output, cacheRead } = message.usage;
          return {
            role: message.role,
            usage: { inputTokens: input, outputTokens: output, cacheReadInputTokens: cacheRead },
          };
        },
      );
    },
  };
}
