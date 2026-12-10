import { describe, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "./routes.js";

describe("routes", () => {
  it("GET /api/health → 200 {ok:true}", async () => {
    const app = createApp({ agent: null, memoryDir: "/tmp" });
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("GET /api/unknown → 404 {error:not found}", async () => {
    const app = createApp({ agent: null, memoryDir: "/tmp" });
    const res = await request(app).get("/api/unknown");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });
});
