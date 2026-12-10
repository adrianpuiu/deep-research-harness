/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": "http://localhost:3001",
    },
  },
  test: {
    // Single vitest config for server + client tests.
    // Default environment is node; tests under src/** opt into jsdom with a
    // per-file docblock: `// @vitest-environment jsdom` (vitest 5 removed the
    // environmentMatch/environmentMatchGlobs config option).
    environment: "node",
  },
});
