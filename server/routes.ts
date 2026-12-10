import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SseEvent } from "../shared/sse-events.js";

/**
 * The agent surface the routes consume (satisfied by Task 4's ResearchAgent;
 * declared structurally so route tests use a scriptable fake).
 */
export interface AgentRoutes {
  /** One research run. Events flow through `send`; resolves when the run settles. */
  prompt(text: string, send: (event: SseEvent) => void): Promise<unknown>;
  steer(text: string): Promise<void>;
  reset(): Promise<void>;
}

/**
 * Typed `app.locals.broadcast`: set by the chat route while a chat response
 * stream is open; server/index.ts wires the memory watcher to it. With no
 * active stream it is unset and memory events are dropped.
 */
declare global {
  namespace Express {
    interface Locals {
      broadcast?: (event: SseEvent) => void;
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A loopback Host header: `localhost`, `127.0.0.1`, or `[::1]`, with an optional port. */
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

/** Is `origin` an http(s) origin on loopback — the app itself, the dev proxy included? */
function isLoopbackOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    return (
      (protocol === "http:" || protocol === "https:") &&
      (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]")
    );
  } catch {
    // "null" (sandboxed frame) and malformed origins are not loopback.
    return false;
  }
}

/**
 * Request guard for `/api` — a local, unauthenticated API needs both halves:
 *
 * - **Host:** a page on `evil.example` can rebind that name to 127.0.0.1 and
 *   then read the API same-origin (DNS rebinding). Only loopback Hosts pass.
 * - **Origin:** a body-less POST needs no CORS preflight, so any page the
 *   user visits could otherwise reset the session or start a run. State-
 *   changing requests with a foreign Origin are rejected; an absent Origin is
 *   fine (curl, a proxy). Reads are left to CORS, which already hides them.
 *
 * This is a browser-side defense, not authentication: anything that can speak
 * plain HTTP to the loopback port is still trusted.
 */
function requestGuard(req: Request, res: Response, next: NextFunction): void {
  const host = req.headers.host;
  if (host === undefined || !LOOPBACK_HOST.test(host)) {
    res.status(403).json({ error: "forbidden Host: the API answers loopback only" });
    return;
  }
  const origin = req.headers.origin;
  if (
    origin !== undefined &&
    req.method !== "GET" &&
    req.method !== "HEAD" &&
    !isLoopbackOrigin(origin)
  ) {
    res.status(403).json({ error: "forbidden Origin for a state-changing request" });
    return;
  }
  next();
}

/** Is the response stream still writable (the SSE write guard)? */
function writable(res: { writableEnded: boolean; destroyed: boolean }): boolean {
  return !res.writableEnded && !res.destroyed;
}

export function createApp(opts: { agent: AgentRoutes; memoryDir: string }): Express {
  const { agent, memoryDir } = opts;
  const app = express();

  // Before anything else, and before body parsing: a rejected request does no work.
  app.use("/api", requestGuard);
  app.use(express.json());

  /** Chat runs in flight (queued or running); gates /api/steer. */
  let activeChatRuns = 0;

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/chat", (req, res) => {
    const message = req.body?.message;
    if (typeof message !== "string" || message.length === 0) {
      res.status(400).json({ error: "message required" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();
    // A dying socket must not crash the process: stream errors are swallowed.
    res.on("error", () => {});

    const writeEvent = (event: SseEvent): void => {
      if (!writable(res)) return;
      try {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch {
        // Socket died mid-write: the run continues without the stream.
      }
    };

    // Memory-watcher broadcast hook: valid while this stream is open. A
    // later stream may replace it; each unregister only clears its own hook.
    app.locals.broadcast = writeEvent;
    res.on("close", () => {
      if (app.locals.broadcast === writeEvent) app.locals.broadcast = undefined;
    });

    activeChatRuns++;
    agent
      .prompt(message, writeEvent)
      .catch((error) => {
        // ResearchAgent.prompt never rejects; this defensive path ends the
        // stream — it must be observable, not silent.
        console.error("[chat] prompt rejected:", errorMessage(error));
      })
      .finally(() => {
        activeChatRuns--;
        if (writable(res)) res.end();
      });
  });

  app.post("/api/steer", (req, res) => {
    const message = req.body?.message;
    if (typeof message !== "string" || message.length === 0) {
      res.status(400).json({ error: "message required" });
      return;
    }
    // Only steer a live run — steering an idle agent would trigger session
    // creation for nothing.
    if (activeChatRuns === 0) {
      res.status(409).json({ ok: false, error: "no active run" });
      return;
    }
    agent.steer(message).then(
      () => res.json({ ok: true }),
      (error) => res.status(500).json({ ok: false, error: errorMessage(error) }),
    );
  });

  app.post("/api/session/reset", (_req, res) => {
    agent.reset().then(
      () => res.json({ ok: true }),
      (error) => res.status(500).json({ ok: false, error: errorMessage(error) }),
    );
  });

  app.get("/api/memory/index", (_req, res) => {
    readFile(path.join(memoryDir, "index.json"), "utf-8").then(
      (text) => {
        try {
          res.json(JSON.parse(text));
        } catch {
          res.json([]); // corrupt index.json is a client-fixable state, not a 500
        }
      },
      (error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") res.json([]);
        else res.status(500).json({ error: errorMessage(error) });
      },
    );
  });

  app.get("/api/memory/file", (req, res) => {
    const rel = req.query.path;
    if (typeof rel !== "string" || rel.length === 0) {
      res.status(400).json({ error: "path required" });
      return;
    }
    if (!isSafeMemoryPath(rel, memoryDir)) {
      res.status(400).json({ error: "path must be relative and inside the memory directory" });
      return;
    }
    readFile(path.resolve(memoryDir, rel), "utf-8").then(
      (content) => res.json({ path: rel, content }),
      (error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") res.status(404).json({ error: "not found" });
        // A directory path (path=.) reads as EISDIR: a client-fixable request, not a 500.
        else if ((error as NodeJS.ErrnoException).code === "EISDIR")
          res.status(400).json({ error: "path is a directory" });
        else res.status(500).json({ error: errorMessage(error) });
      },
    );
  });

  // 404 fallthrough for unknown /api routes. Scoped to /api so static serving
  // (registered by server/index.ts in production) still sees non-API requests.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not found" });
  });

  return app;
}

/**
 * A memory path is safe when it is relative, contains no `..` segment, and
 * resolves inside the memory directory (belt-and-braces for OS-specific
 * separator quirks).
 */
function isSafeMemoryPath(rel: string, memoryDir: string): boolean {
  if (path.isAbsolute(rel)) return false;
  if (rel.split(/[\\/]+/).includes("..")) return false;
  const root = path.resolve(memoryDir);
  const target = path.resolve(memoryDir, rel);
  return target === root || target.startsWith(root + path.sep);
}
