import "dotenv/config";
import { fileURLToPath } from "node:url";
import path from "node:path";
import express from "express";
import { createApp } from "./routes.js";
import { ResearchAgent, createRealSession } from "./agent.js";
import { watchMemory } from "./memory-watch.js";

// The research agent home carries AGENTS.md, the brain, skills, and memory/.
const agentHome = path.resolve("agent-home");
const memoryDir = path.join(agentHome, "memory");

const agent = new ResearchAgent({
  sessionFactory: () => createRealSession(agentHome),
});

const app = createApp({ agent, memoryDir });

// Memory changes broadcast into the active chat stream as {type:"memory"}
// events. With no open stream the callback is unset and events are dropped;
// the watcher lives as long as the process.
watchMemory(memoryDir, (file) => {
  app.locals.broadcast?.({ type: "memory", file });
});

// In production, also serve the built client from dist/.
if (process.env.NODE_ENV === "production") {
  const distDir = fileURLToPath(new URL("../dist", import.meta.url));
  app.use(express.static(distDir));
}

const port = 3001;
// Loopback only: the documented v1 posture is a local, single-user app —
// never expose the agent's tools and memory to the network.
app.listen(port, "127.0.0.1", () => {
  console.log(`deep-research server listening on http://localhost:${port}`);
});
