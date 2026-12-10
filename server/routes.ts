import express, { type Express } from "express";

/**
 * Build the Express app. `agent` and `memoryDir` are accepted now to pin the
 * route-layer interface but are ignored until Task 5 wires the real
 * ResearchAgent and memory endpoints.
 */
export function createApp(opts: {
  agent: unknown;
  memoryDir: string;
}): Express {
  const app = express();

  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  // 404 fallthrough for unknown /api routes. Scoped to /api so static serving
  // (registered by server/index.ts in production) still sees non-API requests.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not found" });
  });

  return app;
}
