import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RawSessionEvent, UsageFields } from "./agent-events.js";
import type { SseEvent } from "../shared/sse-events.js";
import { ResearchAgent, type AgentLike } from "./agent.js";

/**
 * Scriptable `AgentLike` fake: a manual event emitter plus a controllable
 * prompt. `promptImpl` decides what each prompt does (emit events, append
 * messages, resolve, or reject), standing in for a real pi SDK run.
 */
class FakeAgent implements AgentLike {
  readonly listeners = new Set<(event: RawSessionEvent) => void>();
  readonly messages: Array<{ role: string; usage?: UsageFields }> = [];
  readonly promptTexts: string[] = [];
  readonly steerCalls: string[] = [];
  disposed = false;
  /** Behavior of the next `prompt()` call. Resolves immediately by default. */
  promptImpl: (text: string) => Promise<void> = async () => {};

  subscribe(listener: (event: RawSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async prompt(text: string): Promise<void> {
    this.promptTexts.push(text);
    return this.promptImpl(text);
  }

  async steer(text: string): Promise<unknown> {
    this.steerCalls.push(text);
    return "queued";
  }

  dispose(): void {
    this.disposed = true;
  }

  /** Deliver a session event to every current listener, like the SDK would. */
  emit(event: RawSessionEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

/** A promise the test controls, standing in for a run still in flight. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Macrotask hop so pending microtasks (queue start, session creation) settle. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Every run logs its usage line. console.log is silenced for this file so the
// output stays pristine; the first test asserts on the spy.
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("ResearchAgent", () => {
  it("one run: status thinking, text and tool events with inferred statuses, done usage, ends status idle", async () => {
    const log = vi.mocked(console.log);
    const fake = new FakeAgent();
    let factoryCalls = 0;
    const agent = new ResearchAgent({
      sessionFactory: async () => {
        factoryCalls++;
        return fake;
      },
    });
    // Prior history: must not be counted in this run's usage.
    fake.messages.push(
      { role: "user" },
      { role: "assistant", usage: { inputTokens: 9999, outputTokens: 9999, cacheReadInputTokens: 9999 } },
    );

    fake.promptImpl = async () => {
      fake.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Deep research " } });
      fake.emit({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "ls src" } });
      fake.emit({ type: "tool_execution_end", toolCallId: "call_1", toolName: "bash" });
      fake.emit({ type: "tool_execution_start", toolName: "write", parentToolCallId: "call_9" });
      // A codemode batch's nested fetch that fails: reading (not searching),
      // its source host summarized, the failure marked on tool_end.
      fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_a",
        toolName: "mcp__exa__web_fetch_exa",
        args: { urls: ["https://example.com/a"], maxCharacters: 20000 },
        parentToolCallId: "call_9",
      });
      fake.emit({ type: "tool_execution_end", toolCallId: "call_a", toolName: "mcp__exa__web_fetch_exa", isError: true });
      fake.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "report" } });
      // The run's own user message lands between the snapshots: skipped for usage.
      fake.messages.push({ role: "user" });
      fake.messages.push({ role: "assistant", usage: { inputTokens: 1200, outputTokens: 80, cacheReadInputTokens: 40 } });
    };

    const events: SseEvent[] = [];
    const usage = await agent.prompt("How do SSE streams work?", (event) => events.push(event));

    expect(events).toEqual([
      { type: "status", state: "thinking" },
      { type: "text", delta: "Deep research " },
      {
        type: "tool",
        name: "bash",
        args: '{"command":"ls src"}',
        summary: "ls src",
        toolCallId: "call_1",
        nested: false,
      },
      { type: "status", state: "reading" },
      { type: "tool_end", name: "bash", toolCallId: "call_1" },
      { type: "tool", name: "write", nested: true },
      { type: "status", state: "writing" },
      {
        type: "tool",
        name: "mcp__exa__web_fetch_exa",
        args: '{"urls":["https://example.com/a"],"maxCharacters":20000}',
        summary: "example.com",
        toolCallId: "call_a",
        nested: true,
      },
      { type: "status", state: "reading" },
      { type: "tool_end", name: "mcp__exa__web_fetch_exa", toolCallId: "call_a", isError: true },
      { type: "text", delta: "report" },
      { type: "status", state: "idle" },
      {
        type: "done",
        usage: { modelCalls: 1, toolCalls: 3, inputTokens: 1200, outputTokens: 80, cacheReadTokens: 40 },
      },
    ]);
    expect(usage).toEqual({ modelCalls: 1, toolCalls: 3, inputTokens: 1200, outputTokens: 80, cacheReadTokens: 40 });
    expect(factoryCalls).toBe(1);
    expect(fake.promptTexts).toEqual(["How do SSE streams work?"]);
    // The same usage line the client renders is logged server-side, once per run.
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[agent] Run finished · 1 model call · 3 tool calls · 1.2k in · 80 out · 40 cache-read tokens",
    );
  });

  it("queues concurrent prompts: the second run starts only after the first resolves", async () => {
    const fake = new FakeAgent();
    let factoryCalls = 0;
    const agent = new ResearchAgent({
      sessionFactory: async () => {
        factoryCalls++;
        return fake;
      },
    });
    const gate = deferred();
    const order: string[] = [];
    fake.promptImpl = async (text) => {
      order.push(`start:${text}`);
      if (text === "first") await gate.promise;
      order.push(`end:${text}`);
    };

    const first = agent.prompt("first", () => {});
    const second = agent.prompt("second", () => {});
    await flushMicrotasks();

    // The second prompt is parked in the queue while the first is in flight.
    expect(order).toEqual(["start:first"]);
    expect(factoryCalls).toBe(1);

    gate.resolve();
    await first;
    await second;
    expect(order).toEqual(["start:first", "end:first", "start:second", "end:second"]);
    expect(fake.promptTexts).toEqual(["first", "second"]);
  });

  it("a rejected prompt emits error + done, resolves without rejecting, and the queue survives", async () => {
    const fake = new FakeAgent();
    const agent = new ResearchAgent({ sessionFactory: async () => fake });
    fake.promptImpl = async () => {
      // One tool call completes before the failure: partial usage is reported.
      fake.emit({ type: "tool_execution_start", toolName: "bash", args: { command: "grep -r topic" } });
      throw new Error("model exploded");
    };

    const events: SseEvent[] = [];
    const usage = await agent.prompt("Q", (event) => events.push(event));

    expect(events).toEqual([
      { type: "status", state: "thinking" },
      { type: "tool", name: "bash", args: '{"command":"grep -r topic"}', summary: "grep -r topic", nested: false },
      { type: "status", state: "reading" },
      { type: "error", message: "model exploded" },
      { type: "status", state: "idle" },
      { type: "done", usage: { modelCalls: 0, toolCalls: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } },
    ]);
    expect(usage).toEqual({ modelCalls: 0, toolCalls: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });

    // The queue is not poisoned: the next prompt runs normally.
    fake.promptImpl = async () => {};
    const after: SseEvent[] = [];
    await agent.prompt("again", (event) => after.push(event));
    expect(fake.promptTexts).toEqual(["Q", "again"]);
    expect(after.at(-1)?.type).toBe("done");
  });

  it("reset mid-run resolves, disposes the session, and the next prompt calls the factory again", async () => {
    const fake1 = new FakeAgent();
    let current: FakeAgent = fake1;
    let factoryCalls = 0;
    const agent = new ResearchAgent({
      sessionFactory: async () => {
        factoryCalls++;
        return current;
      },
    });
    const gate = deferred();
    fake1.promptImpl = async () => {
      fake1.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "partial" } });
      await gate.promise;
      fake1.messages.push({ role: "assistant", usage: { inputTokens: 10, outputTokens: 5 } });
    };

    const events: SseEvent[] = [];
    const run = agent.prompt("Q", (event) => events.push(event));
    await flushMicrotasks(); // run 1 is in flight now

    await agent.reset();
    expect(fake1.disposed).toBe(true);

    // The in-flight run still completes and reports its usage.
    gate.resolve();
    const usage = await run;
    expect(usage).toEqual({ modelCalls: 1, toolCalls: 0, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 });
    expect(events.at(-1)).toEqual({
      type: "done",
      usage: { modelCalls: 1, toolCalls: 0, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 },
    });

    // The next prompt gets a fresh session from the factory.
    const fake2 = new FakeAgent();
    current = fake2;
    fake2.promptImpl = async () => {
      fake2.messages.push({ role: "assistant", usage: { inputTokens: 1 } });
    };
    await agent.prompt("next", () => {});
    expect(factoryCalls).toBe(2);
    expect(fake2.promptTexts).toEqual(["next"]);
    expect(fake1.promptTexts).toEqual(["Q"]);
  });

  it("with the SDK's dispose semantics (abort settles the run, then its tool_end arrives): a mid-run reset ends the stream with done", async () => {
    // Mirrors what the real SDK did on a live mid-run reset: dispose() aborts
    // the in-flight tool, its tool_end still reaches the subscriber, the
    // prompt settles, and no further events flow.
    const fake1 = new FakeAgent();
    let current: FakeAgent = fake1;
    let factoryCalls = 0;
    const agent = new ResearchAgent({
      sessionFactory: async () => {
        factoryCalls++;
        return current;
      },
    });
    fake1.promptImpl = async () => {
      fake1.emit({
        type: "tool_execution_start",
        toolCallId: "call_a",
        toolName: "mcp__exa__web_fetch_exa",
        args: { urls: ["https://example.com/a"] },
        parentToolCallId: "call_parent",
      });
      await new Promise<void>((resolve) => {
        const tick = (): void => {
          setTimeout(() => (fake1.disposed ? resolve() : tick()), 5);
        };
        tick();
      });
      fake1.emit({ type: "tool_execution_end", toolCallId: "call_a", toolName: "mcp__exa__web_fetch_exa" });
    };

    const events: SseEvent[] = [];
    const run = agent.prompt("Q", (event) => events.push(event));
    await flushMicrotasks(); // the fetch is in flight now

    await agent.reset();
    const usage = await run;

    expect(events.slice(-3)).toEqual([
      { type: "tool_end", name: "mcp__exa__web_fetch_exa", toolCallId: "call_a" },
      { type: "status", state: "idle" },
      { type: "done", usage: { modelCalls: 0, toolCalls: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } },
    ]);
    expect(usage.toolCalls).toBe(1);

    // The next prompt gets a fresh session.
    const fake2 = new FakeAgent();
    current = fake2;
    await agent.prompt("next", () => {});
    expect(factoryCalls).toBe(2);
    expect(fake2.promptTexts).toEqual(["next"]);
  });

  it("reset while the session is still being created: the run never uses the disposed session — it ends with error + done", async () => {
    const fake1 = new FakeAgent();
    let current: FakeAgent = fake1;
    let factoryCalls = 0;
    const creating = deferred(); // stands in for resource loading + MCP connect
    const agent = new ResearchAgent({
      sessionFactory: async () => {
        factoryCalls++;
        await creating.promise;
        return current;
      },
    });

    const events: SseEvent[] = [];
    const run = agent.prompt("Q", (event) => events.push(event));
    await flushMicrotasks(); // the run is parked on session creation

    await agent.reset(); // lands inside the creation window
    creating.resolve();

    const usage = await run;
    // The session that finished creating was disposed by the reset: the run
    // must not prompt it (live, that ran the prompt with every event lost).
    expect(fake1.disposed).toBe(true);
    expect(fake1.promptTexts).toEqual([]);
    expect(events).toEqual([
      { type: "status", state: "thinking" },
      { type: "error", message: expect.stringContaining("reset") },
      { type: "status", state: "idle" },
      { type: "done", usage: { modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } },
    ]);
    expect(usage.modelCalls).toBe(0);

    // The next prompt creates a fresh session and runs normally on it.
    const fake2 = new FakeAgent();
    current = fake2;
    fake2.promptImpl = async () => {
      fake2.messages.push({ role: "assistant", usage: { inputTokens: 5 } });
    };
    const after = await agent.prompt("next", () => {});
    expect(factoryCalls).toBe(2);
    expect(fake2.promptTexts).toEqual(["next"]);
    expect(after).toEqual({ modelCalls: 1, toolCalls: 0, inputTokens: 5, outputTokens: 0, cacheReadTokens: 0 });
  });

  it("steer forwards to the live session without going through the prompt queue", async () => {
    const fake = new FakeAgent();
    let factoryCalls = 0;
    const agent = new ResearchAgent({
      sessionFactory: async () => {
        factoryCalls++;
        return fake;
      },
    });
    const gate = deferred();
    fake.promptImpl = async () => {
      await gate.promise;
    };

    const run = agent.prompt("Q", () => {});
    await flushMicrotasks(); // run is in flight

    await agent.steer("narrow to primary sources");
    expect(fake.steerCalls).toEqual(["narrow to primary sources"]);
    expect(factoryCalls).toBe(1);

    gate.resolve();
    await run;
  });

  it("a throwing send callback cannot kill the run", async () => {
    const fake = new FakeAgent();
    const agent = new ResearchAgent({ sessionFactory: async () => fake });
    fake.promptImpl = async () => {
      fake.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hi" } });
      fake.messages.push({ role: "assistant", usage: { inputTokens: 3 } });
    };

    const seen: SseEvent[] = [];
    const usage = await agent.prompt("Q", (event) => {
      seen.push(event);
      if (event.type === "status" && event.state === "thinking") throw new Error("stream already closed");
    });

    // Every event still flowed (the throw did not abort mapping or the run).
    expect(seen.map((event) => event.type)).toEqual(["status", "text", "status", "done"]);
    expect(usage.modelCalls).toBe(1);
  });
});
