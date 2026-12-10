import { describe, it, expect, afterEach } from "vitest";
import request from "supertest";
import type { Response as SuperagentResponse } from "superagent";
import type { Express } from "express";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./routes.js";
import { watchMemory } from "./memory-watch.js";
import type { SseEvent, UsageReport } from "../shared/sse-events.js";

/**
 * Route-layer tests: real supertest requests against real express responses.
 * The agent is a fake (scriptable send sequence) so tests pin the HTTP/SSE
 * contract, not the agent (Task 4's tests cover that).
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

/** A promise the test controls, standing in for a run still in flight. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Capture process-level crashes so a disconnect cannot pass silently. */
function captureProcessErrors(): { problems: unknown[]; stop: () => void } {
  const problems: unknown[] = [];
  const onUncaught = (error: unknown): void => {
    problems.push(error);
  };
  const onRejection = (reason: unknown): void => {
    problems.push(reason);
  };
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onRejection);
  return {
    problems,
    stop() {
      process.off("uncaughtException", onUncaught);
      process.off("unhandledRejection", onRejection);
    },
  };
}

/** supertest parse override: collect the raw SSE stream as one UTF-8 string. */
function collectText(res: SuperagentResponse, cb: (err: Error | null, body?: string) => void): void {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  res.on("error", (err: Error) => {
    cb(err);
  });
  res.on("end", () => {
    cb(null, Buffer.concat(chunks).toString("utf8"));
  });
}

/** The live SSE response in the disconnect test: frames arrive, and destroying it aborts the request. */
interface StreamedResponse {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  destroy(): void;
}

/** Parse `data: <json>\n\n` frames into events, asserting the wire format. */
function parseFrames(raw: unknown): SseEvent[] {
  if (typeof raw !== "string") throw new Error(`expected string body, got ${typeof raw}`);
  const frames = raw.split("\n\n").filter((frame) => frame.length > 0);
  for (const frame of frames) {
    if (!frame.startsWith("data: ")) throw new Error(`malformed SSE frame: ${frame}`);
  }
  return frames.map((frame) => JSON.parse(frame.slice("data: ".length)) as SseEvent);
}

const zeroUsage: UsageReport = {
  modelCalls: 0,
  toolCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
};

/**
 * Scriptable fake of the agent surface the routes consume. Mirrors the
 * ResearchAgent contract: prompts queue one-at-a-time (a second prompt waits
 * for the first run to settle) and interleaving is an error.
 */
class FakeRoutesAgent {
  readonly promptTexts: string[] = [];
  readonly steerCalls: string[] = [];
  resetCount = 0;
  /** start:/end: log — proves runs are serialized. */
  readonly runOrder: string[] = [];
  /** Prompts received (queued or running) — for deterministic waits. */
  promptsReceived = 0;
  /** Scripted behavior for every prompt. */
  script: (text: string, send: (event: SseEvent) => void) => Promise<void> = async () => {};
  private queueTail: Promise<unknown> = Promise.resolve();
  private liveRuns = 0;

  prompt(text: string, send: (event: SseEvent) => void): Promise<unknown> {
    this.promptTexts.push(text);
    this.promptsReceived++;
    const run = this.queueTail.then(() => this.runOne(text, send));
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async runOne(text: string, send: (event: SseEvent) => void): Promise<void> {
    if (this.liveRuns > 0) throw new Error("runs interleaved: a run started while another was live");
    this.liveRuns++;
    this.runOrder.push(`start:${text}`);
    try {
      await this.script(text, send);
    } finally {
      this.liveRuns--;
      this.runOrder.push(`end:${text}`);
    }
  }

  async steer(text: string): Promise<void> {
    this.steerCalls.push(text);
  }

  async reset(): Promise<void> {
    this.resetCount++;
  }
}

/** Temp memory dir with `notes/a.md` and a valid index.json. */
async function makeMemoryDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "routes-memory-"));
  tempDirs.push(dir);
  await mkdir(join(dir, "notes"), { recursive: true });
  await writeFile(join(dir, "notes", "a.md"), "A note");
  await writeFile(join(dir, "index.json"), JSON.stringify([{ file: "notes/a.md", title: "A" }]));
  return dir;
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("routes", () => {
  it("GET /api/health → 200 {ok:true}", async () => {
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: "/tmp" });
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("GET /api/unknown → 404 {error:not found}", async () => {
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: "/tmp" });
    const res = await request(app).get("/api/unknown");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });
});

describe("POST /api/chat (SSE)", () => {
  it("happy path: forwards the agent's events verbatim as `data: <json>\\n\\n` frames in order, ending with done", async () => {
    const fake = new FakeRoutesAgent();
    fake.script = async (_text, send) => {
      send({ type: "text", delta: "Researching SSE…" });
      send({ type: "tool", name: "mcp__exa__search", args: '{"query":"sse"}', nested: false });
      send({ type: "status", state: "searching" });
      send({ type: "status", state: "idle" });
      send({ type: "done", usage: { modelCalls: 2, toolCalls: 1, inputTokens: 100, outputTokens: 50, cacheReadTokens: 10 } });
    };
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const res = await request(app).post("/api/chat").send({ message: "How do SSE streams work?" }).parse(collectText);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(fake.promptTexts).toEqual(["How do SSE streams work?"]);
    expect(parseFrames(res.body)).toEqual([
      { type: "text", delta: "Researching SSE…" },
      { type: "tool", name: "mcp__exa__search", args: '{"query":"sse"}', nested: false },
      { type: "status", state: "searching" },
      { type: "status", state: "idle" },
      { type: "done", usage: { modelCalls: 2, toolCalls: 1, inputTokens: 100, outputTokens: 50, cacheReadTokens: 10 } },
    ]);
  });

  it("an error mid-run is still forwarded and the stream still ends with done", async () => {
    const fake = new FakeRoutesAgent();
    fake.script = async (_text, send) => {
      send({ type: "text", delta: "partial" });
      send({ type: "error", message: "model exploded" });
      send({ type: "status", state: "idle" });
      send({ type: "done", usage: zeroUsage });
    };
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const res = await request(app).post("/api/chat").send({ message: "Q" }).parse(collectText);

    expect(res.status).toBe(200);
    const events = parseFrames(res.body);
    expect(events.map((event) => event.type)).toEqual(["text", "error", "status", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", usage: zeroUsage });
  });

  it("without a message → 400 {error}", async () => {
    const fake = new FakeRoutesAgent();
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const res = await request(app).post("/api/chat").send({});

    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
    expect(fake.promptTexts).toEqual([]);
  });

  it("two concurrent chats never interleave: the second run starts only after the first settles", async () => {
    const fake = new FakeRoutesAgent();
    const gate = deferred();
    fake.script = async (text, send) => {
      send({ type: "text", delta: `run:${text}` });
      if (text === "first") await gate.promise;
      send({ type: "status", state: "idle" });
      send({ type: "done", usage: zeroUsage });
    };
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const first = request(app).post("/api/chat").send({ message: "first" }).parse(collectText).then((res) => res);
    await waitFor(() => fake.runOrder.includes("start:first"));
    const second = request(app).post("/api/chat").send({ message: "second" }).parse(collectText).then((res) => res);
    await waitFor(() => fake.promptsReceived === 2);

    // The second prompt is queued: its run has not started while the first is in flight.
    expect(fake.runOrder).toEqual(["start:first"]);

    gate.resolve();
    const [res1, res2] = await Promise.all([first, second]);

    expect(fake.runOrder).toEqual(["start:first", "end:first", "start:second", "end:second"]);
    // Each stream saw only its own run's events.
    expect(parseFrames(res1.body).map((event) => (event.type === "text" ? event.delta : event.type))).toEqual([
      "run:first",
      "status",
      "done",
    ]);
    expect(parseFrames(res2.body).map((event) => (event.type === "text" ? event.delta : event.type))).toEqual([
      "run:second",
      "status",
      "done",
    ]);
  });

  it("client disconnect mid-stream: no crash, the queued run still completes, health check passes", async () => {
    const fake = new FakeRoutesAgent();
    const gate = deferred();
    fake.script = async (_text, send) => {
      send({ type: "text", delta: "partial " });
      await gate.promise;
      // Events after the disconnect must be dropped by the write guard, not crash.
      send({ type: "text", delta: "after disconnect" });
      send({ type: "done", usage: zeroUsage });
    };
    const app = createApp({ agent: fake, memoryDir: "/tmp" });
    const captured = captureProcessErrors();

    try {
      const req = request(app).post("/api/chat").send({ message: "Q" }).buffer(false);
      const chunks: string[] = [];
      const responsePromise = new Promise<StreamedResponse>((resolve) => {
        req.on("response", (res: StreamedResponse) => {
          // Attach synchronously inside the event so the server's first frame
          // (written before the gated run blocks) is not missed.
          res.on("data", (chunk: Buffer) => {
            chunks.push(chunk.toString("utf8"));
          });
          resolve(res);
        });
      });
      // Starts the request and swallows its eventual abort error.
      const settled = req.then(
        () => "ok",
        () => "aborted",
      );
      const res = await responsePromise;
      await waitFor(() => chunks.length > 0);

      res.destroy();
      await delay(50);

      // The process is alive and the server still serves requests.
      const health = await request(app).get("/api/health");
      expect(health.status).toBe(200);
      expect(health.body).toEqual({ ok: true });

      // The queued prompt still runs to completion.
      gate.resolve();
      await waitFor(() => fake.runOrder.includes("end:Q"));
      expect(fake.promptTexts).toEqual(["Q"]);
      await settled; // no hang
    } finally {
      captured.stop();
    }
    expect(captured.problems).toEqual([]);
  });

  it("reset during a run: the stream still ends with done and reset is forwarded (no unhandled rejection)", async () => {
    const fake = new FakeRoutesAgent();
    const gate = deferred();
    fake.script = async (_text, send) => {
      send({ type: "text", delta: "working" });
      await gate.promise;
      send({ type: "status", state: "idle" });
      send({ type: "done", usage: zeroUsage });
    };
    const app = createApp({ agent: fake, memoryDir: "/tmp" });
    const captured = captureProcessErrors();

    try {
      const chat = request(app).post("/api/chat").send({ message: "Q" }).parse(collectText).then((res) => res);
      await waitFor(() => fake.runOrder.includes("start:Q"));

      const resetRes = await request(app).post("/api/session/reset");
      expect(resetRes.status).toBe(200);
      expect(resetRes.body).toEqual({ ok: true });
      expect(fake.resetCount).toBe(1);

      gate.resolve();
      const res = await chat;
      const events = parseFrames(res.body);
      expect(events.at(-1)).toEqual({ type: "done", usage: zeroUsage });
    } finally {
      captured.stop();
    }
    expect(captured.problems).toEqual([]);
  });

  it("memory events broadcast into the active stream (index.ts wiring pattern)", async () => {
    const dir = await makeMemoryDir();
    await mkdir(join(dir, "projects", "x"), { recursive: true });
    await delay(400); // let pre-watch writes age out of FSEvents history
    const fake = new FakeRoutesAgent();
    const gate = deferred();
    fake.script = async (_text, send) => {
      send({ type: "text", delta: "working" });
      await gate.promise;
      send({ type: "done", usage: zeroUsage });
    };
    const app = createApp({ agent: fake, memoryDir: dir });

    // The exact wiring server/index.ts performs.
    let watchedFile: string | undefined;
    const stopWatch = watchMemory(dir, (file) => {
      watchedFile = file;
      app.locals.broadcast?.({ type: "memory", file });
    });

    try {
      const chat = request(app).post("/api/chat").send({ message: "Q" }).parse(collectText).then((res) => res);
      await waitFor(() => typeof app.locals.broadcast === "function");

      await writeFile(join(dir, "projects", "x", "note.md"), "note");
      await waitFor(() => watchedFile !== undefined);
      await delay(50); // frame written into the open stream

      gate.resolve();
      const res = await chat;
      const events = parseFrames(res.body);
      expect(events).toContainEqual({ type: "memory", file: "projects/x/note.md" });
      expect(events.at(-1)).toEqual({ type: "done", usage: zeroUsage });

      // No active stream anymore: the server's close handler unregisters the
      // broadcast hook shortly after the client sees the stream end — poll
      // for it instead of racing the two events. Further memory events are
      // dropped.
      await waitFor(() => app.locals.broadcast === undefined);
    } finally {
      stopWatch();
    }
  });
});

describe("POST /api/steer", () => {
  it("with no active run → 409 {ok:false,error:'no active run'} and the agent is not called", async () => {
    const fake = new FakeRoutesAgent();
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const res = await request(app).post("/api/steer").send({ message: "narrow to primary sources" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ ok: false, error: "no active run" });
    expect(fake.steerCalls).toEqual([]);
  });

  it("during an active run → 200 {ok:true} and the message is forwarded", async () => {
    const fake = new FakeRoutesAgent();
    const gate = deferred();
    fake.script = async () => gate.promise;
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const chat = request(app).post("/api/chat").send({ message: "Q" }).parse(collectText).then((res) => res);
    await waitFor(() => fake.runOrder.includes("start:Q"));

    const res = await request(app).post("/api/steer").send({ message: "narrow to primary sources" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(fake.steerCalls).toEqual(["narrow to primary sources"]);

    gate.resolve();
    await chat;
  });

  it("without a message → 400 {error}", async () => {
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: "/tmp" });
    const res = await request(app).post("/api/steer").send({});
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
  });
});

describe("POST /api/session/reset", () => {
  it("→ 200 {ok:true} and the agent's reset is called", async () => {
    const fake = new FakeRoutesAgent();
    const app = createApp({ agent: fake, memoryDir: "/tmp" });
    const res = await request(app).post("/api/session/reset");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(fake.resetCount).toBe(1);
  });
});

describe("request guard: Host and Origin", () => {
  it("a non-loopback Host header (DNS rebinding) → 403 on every /api route, agent untouched", async () => {
    const fake = new FakeRoutesAgent();
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    for (const host of [
      "evil.example:3001",
      "research.local",
      "192.168.1.5:3001",
      "localhost.evil.example:3001",
      "127.0.0.1.evil.example",
    ]) {
      const reset = await request(app).post("/api/session/reset").set("Host", host);
      expect(reset.status, host).toBe(403);
      expect(typeof reset.body.error, host).toBe("string");
      // Reads too: memory files must not be readable through a rebound name.
      const index = await request(app).get("/api/memory/index").set("Host", host);
      expect(index.status, host).toBe(403);
    }
    expect(fake.resetCount).toBe(0);
    expect(fake.promptTexts).toEqual([]);
  });

  it("loopback Host forms pass: localhost, 127.0.0.1, [::1], with or without a port", async () => {
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: "/tmp" });

    for (const host of [
      "localhost:3001",
      "localhost:5173", // the Vite dev proxy forwards the browser's Host
      "127.0.0.1:3001",
      "[::1]:3001",
      "localhost",
      "LOCALHOST:3001",
    ]) {
      const res = await request(app).get("/api/health").set("Host", host);
      expect(res.status, host).toBe(200);
    }
  });

  it("a foreign Origin on a state-changing request → 403 (a body-less POST needs no CORS preflight)", async () => {
    const fake = new FakeRoutesAgent();
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    const reset = await request(app)
      .post("/api/session/reset")
      .set("Origin", "https://evil.example");
    expect(reset.status).toBe(403);
    expect(typeof reset.body.error).toBe("string");

    const chat = await request(app)
      .post("/api/chat")
      .set("Origin", "http://evil.example:8080")
      .send({ message: "run my prompt" });
    expect(chat.status).toBe(403);

    const steer = await request(app).post("/api/steer").set("Origin", "null").send({ message: "x" });
    expect(steer.status).toBe(403);

    // Nothing reached the agent.
    expect(fake.resetCount).toBe(0);
    expect(fake.promptTexts).toEqual([]);
    expect(fake.steerCalls).toEqual([]);
  });

  it("a loopback Origin, or none at all (curl, a proxy), passes on state-changing routes", async () => {
    const fake = new FakeRoutesAgent();
    const app = createApp({ agent: fake, memoryDir: "/tmp" });

    for (const origin of [
      "http://localhost:5173", // dev: the Vite proxy forwards the page's Origin
      "http://localhost:3001", // production
      "http://127.0.0.1:3001",
      "http://[::1]:5173",
    ]) {
      const res = await request(app).post("/api/session/reset").set("Origin", origin);
      expect(res.status, origin).toBe(200);
      expect(res.body, origin).toEqual({ ok: true });
    }
    expect(fake.resetCount).toBe(4);
  });

  it("a foreign Origin on a GET is left to CORS (the browser already hides the response)", async () => {
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: "/tmp" });
    const res = await request(app).get("/api/health").set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
  });
});

describe("GET /api/memory/file", () => {
  it("a valid relative path → 200 {path, content}", async () => {
    const dir = await makeMemoryDir();
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/file").query({ path: "notes/a.md" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ path: "notes/a.md", content: "A note" });
  });

  it("path traversal (../..) → 400 {error}, including URL-encoded", async () => {
    const dir = await makeMemoryDir();
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const traversal = await request(app).get("/api/memory/file").query({ path: "../../secrets" });
    expect(traversal.status).toBe(400);
    expect(typeof traversal.body.error).toBe("string");

    const encoded = await request(app).get("/api/memory/file?path=%2e%2e%2f%2e%2e%2fsecrets");
    expect(encoded.status).toBe(400);
    expect(typeof encoded.body.error).toBe("string");
  });

  it("an absolute path (/etc/passwd) → 400 {error}", async () => {
    const dir = await makeMemoryDir();
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/file?path=/etc/passwd");

    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
  });

  it("a directory path (path=.) → 400 {error}, not a 500 EISDIR", async () => {
    const dir = await makeMemoryDir();
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/file").query({ path: "." });

    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
  });

  it("a missing file → 404 {error}", async () => {
    const dir = await makeMemoryDir();
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/file").query({ path: "notes/missing.md" });

    expect(res.status).toBe(404);
    expect(typeof res.body.error).toBe("string");
  });
});

describe("GET /api/memory/index", () => {
  it("parses index.json → 200 with the parsed entries", async () => {
    const dir = await makeMemoryDir();
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/index");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ file: "notes/a.md", title: "A" }]);
  });

  it("corrupt index.json → 200 [] (never 500)", async () => {
    const dir = await makeMemoryDir();
    await writeFile(join(dir, "index.json"), "not json {{{");
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/index");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("missing index.json → 200 []", async () => {
    const dir = await mkdtemp(join(tmpdir(), "routes-empty-"));
    tempDirs.push(dir);
    const app = createApp({ agent: new FakeRoutesAgent(), memoryDir: dir });

    const res = await request(app).get("/api/memory/index");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
