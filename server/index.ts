import "dotenv/config";
import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "./routes.js";

// Real agent wiring lands in Task 4/5; null is the placeholder until then.
const app = createApp({ agent: null, memoryDir: "agent-home/memory" });

// In production, also serve the built client from dist/.
if (process.env.NODE_ENV === "production") {
  const distDir = fileURLToPath(new URL("../dist", import.meta.url));
  app.use(express.static(distDir));
}

const port = 3001;
app.listen(port, () => {
  console.log(`deep-research server listening on http://localhost:${port}`);
});
