# Deep Research Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local single-user web app: research question in, cited report out, with live progress, mid-run steering, and accumulating memory — built on the pi SDK (server) and shadcn/ui (client).

**Architecture:** Express embeds a pi `AgentSession` pointed at `agent-home/` (AGENTS.md + brain.md + memory + skills = the domain brain); SSE streams text/tool/status/memory events to a Vite React SPA that renders a chat shell plus a live report panel. Research runs as five file-backed phases (plan → search → read → notes → report) inside the brain, not in app code.

**Tech Stack:** TypeScript (ESM), Node 22, Express 5, `@earendil-works/pi-coding-agent` ^1.9.0, Vite + React 19 + Tailwind v4 + shadcn/ui (CLI-installed components, chat primitives), vitest + supertest (server), vitest + jsdom + @testing-library/react (client).

**Spec:** `docs/superpowers/specs/2026-12-10-deep-research-harness-design.md` — read it first; its "Review resolutions" section pins protocol semantics (mid-run questions end turns; nested tool events forwarded; status inferred from tool names; no approval gate in v1; server-computed usage).

## Global Constraints

- Node floor ≥ 22: `.nvmrc` contains `22` (advisory reproducible dev version); `.npmrc` contains `engine-strict=true`; `package.json` has `"type": "module"` and `"engines": {"node": ">=22"}`. The floor is what the guard enforces — the machine runs Node 26 (ruled 2026-12-10; see SDD ledger).
- Server runs on port 3001; Vite dev server proxies `/api` to it. No other ports.
- pi SDK version pinned `^1.9.0`; if a signature in this plan disagrees with `node_modules/@earendil-works/pi-coding-agent/dist/core/*.d.ts`, the `.d.ts` wins — note the discrepancy in the commit message.
- Auth/model/MCP come from the host machine's global pi config (`~/.pi/agent/auth.json`, `~/.pi/agent/mcp.json` — Exa already configured). No new API keys.
- One in-memory session for the app lifetime; `POST /api/session/reset` disposes and recreates. The knowledge persists in `agent-home/memory/`, not the session.
- Server must be restarted after any edit under `agent-home/` (documented in README).
- Follow the shadcn skill while writing client code: compose installed components (chat primitives `MessageScroller`/`Message`/`Bubble`/`Marker`; `Tabs`/`Table`/`Badge`/`Resizable`/`Command`/`AlertDialog`/`Skeleton`/`Spinner`), semantic tokens only, `gap-*` not `space-*`, and run `npx shadcn@latest docs <component>` (and fetch the listed URLs) before writing code that uses any component.
- Every task ends with a conventional commit (`feat:`, `test:`, `chore:`). Tests run with `npm test` (single `vitest` config covering server + client).
- Brain content is a contract: `agent-home` files must keep the exact heading/section strings the content-contract tests assert.

## Review Focus

The failure modes below are not covered by feature tests alone; each is pinned to its owning task.

1. **Path traversal on `GET /api/memory/file?path=`** (`../../auth.json` or absolute paths must not read outside `agent-home/memory/`) → rejected with 400. Test in Task 5.
2. **Client disconnects mid-SSE run** — server must not crash or throw on writes to a closed response; the queued prompt still completes; the next request works. Test in Task 5.
3. **Concurrent `POST /api/chat`** — second request waits for the first (queue serialization), never interleaves events into the wrong stream. Test in Task 5.
4. **Corrupt `agent-home/memory/index.json`** (hand-edited or partial write) — `GET /api/memory/index` returns `[]`, never a 500. Test in Task 5.
5. **`POST /api/session/reset` during an active run** — aborts cleanly: stream ends with `done`, no unhandled rejection, next prompt gets a fresh session. Test in Task 5.

## File Structure

```
/Users/agp/Desktop/research/
├── package.json  tsconfig.json  vite.config.ts  index.html
├── .nvmrc  .npmrc  .gitignore  README.md  components.json (shadcn)
├── shared/sse-events.ts        SSE event types (server + client import)
├── server/
│   ├── index.ts                bootstrap: createApp + listen(3001) (+ static dist/ in prod)
│   ├── agent-events.ts         pure mapping: session events → SseEvent, status inference, usage
│   ├── agent.ts                AgentLike + createRealSession (pi wiring) + ResearchAgent (queue/steer/reset)
│   ├── memory-watch.ts         recursive fs.watch on agent-home/memory → callback
│   └── routes.ts               createApp({agent, memoryDir}) — all /api endpoints
├── src/                        Vite React client
│   ├── main.tsx  App.tsx  index.css  lib/utils.ts (cn)
│   ├── lib/sse-client.ts       streamSse(url, body, onEvent)
│   ├── lib/parse-sources.ts    parseSources(sourcesMd, notesMd) → SourceRow[]
│   ├── hooks/useChat.ts        chat state machine + send routing (chat vs steer)
│   ├── hooks/useProjects.ts    history list from GET /api/memory/index
│   └── components/
│       ├── ChatPanel.tsx       MessageScroller/Message/Bubble/Marker + input + send/steer
│       ├── ReportPanel.tsx     Resizable + Tabs (Plan | Sources | Notes | Report)
│       ├── SourcesTable.tsx    Table + Badge rows from parseSources
│       ├── ReportView.tsx      react-markdown + [n] citation anchors → SourcesTable
│       └── HistoryCommand.tsx  Command palette (⌘K) over useProjects
├── agent-home/
│   ├── AGENTS.md               orientation (generic; points at brain/brain.md)
│   ├── brain/brain.md          the five-phase research procedure + memory/guardrail rules
│   ├── skills/web-research/SKILL.md
│   └── memory/{index.json ([]), facts.json ({}), projects/.gitkeep, uploads/.gitkeep}
└── docs/superpowers/{specs,plans}/…  (this plan + the design doc)
```

---

### Task 1: Project scaffold + health endpoint

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `.nvmrc`, `.npmrc`, `.gitignore`, `server/index.ts`, `server/routes.ts` (health only), `src/main.tsx`, `src/App.tsx` (placeholder), `src/index.css`
- Test: `server/routes.test.ts`

**Interfaces:**
- Produces: `createApp(opts: { agent: unknown; memoryDir: string }): Express` in `server/routes.ts` (agent ignored until Task 5); `GET /api/health` → `{ok: true}`. Port 3001 via `server/index.ts`.

- [ ] **Step 1: Scaffold.** `npm init -y` then set Global Constraint fields; install deps: `npm i express @earendil-works/pi-coding-agent dotenv` and `npm i -D typescript tsx vitest supertest @types/express @types/node vite @vitejs/plugin-react react react-dom @types/react @types/react-dom tailwindcss @tailwindcss/vite` (plus `concurrently` for the dev script). Vite React template files (`index.html`, `src/main.tsx`, `vite.config.ts` with `/api` proxy to `http://localhost:3001`, Tailwind v4 via `@tailwindcss/vite` + `@import "tailwindcss"` in `src/index.css`). Server tsconfig: strict, `module: "NodeNext"`; client uses Vite defaults. Scripts: `dev` (concurrently server+client), `dev:server` (`tsx watch server/index.ts`), `dev:client` (`vite`), `build` (`vite build`), `start` (`tsx server/index.ts`), `test` (`vitest run`). One vitest config, environment `node` with a jsdom `environmentMatch` for `src/**` tests.
- [ ] **Step 2: Write the failing test** — `server/routes.test.ts`: `GET /api/health` returns 200 and `{ok: true}`.

```ts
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
});
```

- [ ] **Step 3: Run it to verify it fails.** `npm test` → FAIL (cannot import `./routes.js`).
- [ ] **Step 4: Implement** `createApp` in `server/routes.ts` (express JSON body, `/api/health`, 404 fallthrough) and `server/index.ts` (`createApp` with real agent placeholder `null` for now, `listen(3001)`; production also serves `dist/` statically).
- [ ] **Step 5: Verify** `npm test` → PASS; `npm run dev:server` prints a startup line; `npm run build` succeeds.
- [ ] **Step 6: Commit.** `git init` first (repo root is the project), then `git add -A && git commit -m "chore: scaffold express+vite project with health endpoint"`.

### Task 2: The brain (agent-home)

**Files:**
- Create: `agent-home/AGENTS.md`, `agent-home/brain/brain.md`, `agent-home/skills/web-research/SKILL.md`, `agent-home/memory/index.json`, `agent-home/memory/facts.json`, `agent-home/memory/projects/.gitkeep`, `agent-home/memory/uploads/.gitkeep`
- Test: `agent-home/brain.test.ts`

**Interfaces:**
- Consumes: nothing (pure content + seeds).
- Produces: the brain contract other tasks rely on — sources.md line format `[n] URL — title — note`; five phases named `## Phase 1: Clarify & plan` … `## Phase 5: Write back`; project artifacts at `memory/projects/<slug>/{plan,sources,notes,report}.md`.

- [ ] **Step 1: Write the failing content-contract test** — `agent-home/brain.test.ts`: reads the files and asserts (a) `AGENTS.md` contains `brain/brain.md` and the string "memory rules"; (b) `brain.md` contains the five phase headings exactly as above, the citation rule string "no claims without citations", the memory-loop rule ("read" + `index.json` at start / write-back before turn end), the guardrail "never rewrite AGENTS.md or brain.md without double confirmation", and the sources.md format line `[n] URL — title — note`; (c) `skills/web-research/SKILL.md` exists and mentions query patterns and source-quality heuristics; (d) `index.json` parses to `[]` and `facts.json` to `{}`.
- [ ] **Step 2: Run to verify it fails** (files absent).
- [ ] **Step 3: Write the files.** Base them on the pi-agent-app skill templates at `/Users/agp/.pi/agent/skills/pi-agent-app/assets/agent-home/` (AGENTS.md stays orientation-only; ALL research logic in brain.md). brain.md implements the spec's five phases verbatim-in-intent: phase 1 ends the turn on a clarifying question; phase 2 caps ~15 sources; phase 3 batches fetches with codemode when possible and skips dead/paywalled sources with a `⏭` marker line; phase 4 writes report.md with `[n]` citations and `⚠ conflicting` notes; phase 5 extracts facts to facts.json. AGENTS.md states the memory loop and the restart-after-edit rule is README territory, not AGENTS.md.
- [ ] **Step 4: Run tests → PASS.**
- [ ] **Step 5: Terminal smoke (uses host pi auth, one cheap model call).** `cd agent-home && npx pi -p "Read your brain. List your five research phase names only. Do no research."` → expected output contains the five phase names. If `npx pi` is unavailable, use `pi` from PATH with cwd `agent-home`.
- [ ] **Step 6: Commit** `feat: add research brain (AGENTS.md, brain.md, web-research skill, memory seeds)`.

### Task 3: SSE schema + session-event mapping (pure)

**Files:**
- Create: `shared/sse-events.ts`, `server/agent-events.ts`
- Test: `server/agent-events.test.ts`

**Interfaces:**
- Produces (used by Tasks 4–9):
  - `shared/sse-events.ts`: `type StatusState = "thinking" | "searching" | "reading" | "writing" | "idle"`; `interface UsageReport { modelCalls: number; toolCalls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number }`; `type SseEvent = { type: "text"; delta: string } | { type: "tool"; name: string; args?: string; nested: boolean; phase?: string } | { type: "tool_end"; name: string } | { type: "status"; state: StatusState } | { type: "error"; message: string } | { type: "done"; usage: UsageReport } | { type: "memory"; file: string }`.
  - `server/agent-events.ts`: `const MAX_TOOL_ARGS_DISPLAY = 200`; `truncateForDisplay(args: unknown): string | undefined`; `inferStatusFromTool(toolName: string): StatusState`; `sessionEventToSse(event: RawSessionEvent): SseEvent[]`; `computeUsage(messages: UsageFields[], toolCalls: number): UsageReport` where `interface UsageFields { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number }` and `RawSessionEvent` is a structural union covering `message_update` (with `assistantMessageEvent: { type: string; delta?: string }`), `tool_execution_start` (`toolName`, `args?`, `parentToolCallId?`), `tool_execution_end` (`toolName`, `parentToolCallId?`), and a catch-all.

- [ ] **Step 1: Write failing tests** covering: text_delta → `[{type:"text",delta}]`; `tool_execution_start` → `tool` event with `nested: true` when `parentToolCallId` is set, `nested: false` otherwise, `args` JSON-stringified and truncated to 200 chars (with `…`); `tool_execution_end` → `tool_end`; other event types → `[]`; `inferStatusFromTool`: `mcp__exa__web_search_exa` → `searching`, `bash` → `reading`, `write` → `writing`, `edit` → `writing`, unknown → `thinking`; `computeUsage` sums the three token fields across messages and sets `modelCalls = messages.length`.
- [ ] **Step 2: Verify fail. Run. Implement. Verify pass.** (Implement per the spec's Review resolutions #2/#3/#5: nested events forwarded, status inferred, usage server-computed.)
- [ ] **Step 3: Commit** `feat: SSE event schema and session-event mapping`.

### Task 4: Session wiring (ResearchAgent)

**Files:**
- Create: `server/agent.ts`
- Test: `server/agent.test.ts`

**Interfaces:**
- Consumes: `sessionEventToSse`, `inferStatusFromTool`, `computeUsage` (Task 3); `SseEvent`, `UsageReport` (Task 3).
- Produces (used by Task 5):
  - `interface AgentLike { subscribe(l: (e: RawSessionEvent) => void): () => void; prompt(text: string, options?: { images?: unknown[] }): Promise<void>; steer(text: string): Promise<unknown>; dispose(): void; messages: Array<{ role: string; usage?: UsageFields }> }`
  - `async function createRealSession(agentHome: string): Promise<AgentLike>` — real wiring: `DefaultResourceLoader({ cwd: agentHome, agentDir: getAgentDir(), extensionFactories: [createMcpExtension(), createCodemodeExtension({ mode: "on" }), createToolSearchExtension()] })`, `await loader.reload()`, `SettingsManager` override `defaultTools: ["+codemode", "+tool_search"]`, `createAgentSession({ resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(), cwd: agentHome })`, then `await session.bindExtensions({})`; adapt the real session to `AgentLike` (verify against `dist/core/agent-session.d.ts`; the CLI's example 14 is the reference pattern).
  - `class ResearchAgent { constructor(opts: { sessionFactory: () => Promise<AgentLike> }); prompt(text: string, send: (e: SseEvent) => void): Promise<UsageReport>; steer(text: string): Promise<void>; reset(): Promise<void> }` — prompt goes through a promise-chain queue; during a run it subscribes, maps events via Task 3, emits `status` transitions (idle→thinking on start; inferred per tool event; idle in `finally`), counts `tool_execution_start` for `toolCalls`, snapshots message count before the run and sums usage of assistant messages appended during it, and on throw emits `{type:"error", message}` then still resolves (never rejects). `reset()` disposes and drops the cached session.

- [ ] **Step 1: Write failing tests** with a fake `AgentLike` (scriptable event emitter + controllable prompt promise): (a) one run: emits `status thinking`, text deltas as `text` events, a `tool` event, `done` usage with correct counts, and ends `status idle`; (b) two prompts issued concurrently run sequentially (queue: second starts only after first resolves); (c) prompt rejection → `error` event + `done` + no unhandled rejection; (d) reset while a fake run is in flight → resolves, session disposed, next prompt calls the factory again.
- [ ] **Step 2: Verify fail. Run. Implement. Verify pass.** (`createRealSession` itself is exercised in Task 10's E2E, not unit-tested — it needs real auth/model.)
- [ ] **Step 3: Commit** `feat: ResearchAgent with queued prompts, steering, reset, server-side usage`.

### Task 5: Routes, SSE endpoint, memory watch

**Files:**
- Create: `server/memory-watch.ts`; Modify: `server/routes.ts`
- Test: `server/routes.test.ts` (extend), `server/memory-watch.test.ts`

**Interfaces:**
- Consumes: `ResearchAgent` (Task 4), `SseEvent` (Task 3).
- Produces (used by Tasks 7–9):
  - `createApp({ agent: ResearchAgent, memoryDir: string }): Express` with: `POST /api/chat` `{message}` → SSE (`text/event-stream`, `Cache-Control: no-cache`): writes `data: <json>\n\n` per SseEvent, always ends with `done` (even on error); `POST /api/steer` `{message}` → `agent.steer` → `{ok: true}`; `POST /api/session/reset` → `{ok: true}`; `GET /api/memory/index` → parsed `index.json` (or `[]` on parse error/missing); `GET /api/memory/file?path=<rel>` → `{path, content}` with the path resolved under `memoryDir` (400 on traversal/absolute/missing).
  - `server/memory-watch.ts`: `watchMemory(memoryDir: string, cb: (relFile: string) => void): () => void` — recursive `fs.watch`, 300 ms debounce, emits POSIX-relative paths.

- [ ] **Step 1: Write failing tests** for the five Review Focus items plus the happy path: (1) chat happy path with a fake agent (pre-scripted `send` calls) → SSE stream contains text/status/done in order; (2) `/api/memory/file?path=../../secrets` and `path=/etc/passwd` → 400; valid relative path → content; (3) request aborted mid-stream (supertest: `req.on('response', …)` then destroy) → no server error, process stays alive, a subsequent health check passes; (4) two concurrent `/api/chat` → their SSE events never interleave (fake agent asserts serialization, second run starts after first); (5) corrupt `index.json` on disk (write garbage in a temp memoryDir) → `/api/memory/index` → 200 `[]`; (6) reset during a run → stream ends with `done`, no unhandled rejection. Plus `memory-watch.test.ts`: write `a.md` inside a temp dir → cb fires with `projects/x/a.md`-style relative path; unsubscribe stops it.
- [ ] **Step 2: Verify fail. Run. Implement routes + watcher. Verify pass.** SSE write guard: check `res.writableEnded`/`res.destroyed` before each write and swallow write errors; wire `watchMemory` in `server/index.ts` to emit `{type:"memory", file}` events into the *active* SSE stream via a broadcast hook on the app (`app.locals.broadcast`), registered by the chat route.
- [ ] **Step 3: Commit** `feat: SSE chat/steer/reset endpoints, memory file API, memory watcher`.

### Task 6: Client scaffold + shadcn + app shell

**Files:**
- Create: `components.json`, `src/lib/utils.ts`, `src/App.tsx` (real layout), `src/components/ChatPanel.tsx`, `src/components/ReportPanel.tsx` (static shells)
- Test: `src/App.test.tsx`

**Interfaces:**
- Consumes: none yet (static shell; hooks come in Tasks 7–9).
- Produces: layout contract — `App` renders header (title "Deep Research", New research + History + Reset buttons), left `ChatPanel`, right `ReportPanel` behind `Resizable`; ChatPanel/ReportPanel accept their props interfaces (defined in Task 7/8; for now render placeholders).

- [ ] **Step 1: Init shadcn** per its skill: `npx shadcn@latest init` (Vite, default style, base color neutral) then `npx shadcn@latest search chat` and add what the registry offers; also add `button input tabs table badge resizable skeleton command dialog alert-dialog separator scroll-area marker` as available. Fix any import aliases per `npx shadcn@latest info`. Run `npx shadcn@latest docs <component>` and fetch listed URLs before using each (shadcn skill rule).
- [ ] **Step 2: Write failing test** — `src/App.test.tsx` (jsdom): renders "Deep Research" header text and both panel placeholders.
- [ ] **Step 3: Verify fail → implement `App.tsx` layout (shadcn composition rules; chat primitives imported where the registry provides them) → verify pass + `npm run build`.**
- [ ] **Step 4: Commit** `feat: shadcn scaffold and app shell layout`.

### Task 7: useChat + SSE client + live chat

**Files:**
- Create: `src/lib/sse-client.ts`, `src/hooks/useChat.ts`; Modify: `src/components/ChatPanel.tsx`
- Test: `src/hooks/useChat.test.ts`, `src/lib/sse-client.test.ts`

**Interfaces:**
- Consumes: `SseEvent`, `StatusState`, `UsageReport` from `shared/sse-events.ts` (Task 3).
- Produces (used by Tasks 8–9):
  - `streamSse(url: string, body: unknown, onEvent: (e: SseEvent) => void): Promise<void>` — fetch POST, parse the byte stream into `data: <json>` frames.
  - `interface ChatItem { id: string; role: "user" | "assistant" | "marker"; text: string }`
  - `useChat(): { messages: ChatItem[]; status: StatusState; usage: UsageReport | null; streaming: boolean; memoryFiles: string[]; send(text: string): Promise<void> }` — `send` routes: `streaming` → `POST /api/steer` (JSON, ignored events), else `streamSse("/api/chat", {message})`. Reducer: user item on send; `text` deltas append to the trailing assistant item (create if absent); `tool`/`tool_end` append `marker` items ("Searching: '…'" when name matches `mcp__exa`, "Running: <name>" otherwise — helper `describeTool(name: string, args?: string): string`, exported for tests); `status` sets state; `done` sets usage + `streaming:false`; `error` appends a marker with the message; `memory` appends the file to `memoryFiles`.

- [ ] **Step 1: Failing tests** — `sse-client`: a mock `fetch` returning a ReadableStream with two SSE frames → both events received in order; malformed JSON frame skipped without throwing. `useChat` (renderHook + mock fetch): send while idle → POSTs `/api/chat`, streams text into an assistant item, marker added for a `tool` event, `done` → usage + not streaming; send while `streaming` → POSTs `/api/steer` instead; `describeTool("mcp__exa__web_search_exa", '{"query":"pi sdk"}')` → contains "Searching".
- [ ] **Step 2: Verify fail → implement → verify pass; wire ChatPanel to useChat (MessageScroller/Message/Bubble/Marker; input box with send; steer state shown as a Badge on the button while streaming).**
- [ ] **Step 3: Manual check** `npm run dev` → type a message with the real server running (agent-home brain from Task 2 answers as plain chat) → streamed reply renders.
- [ ] **Step 4: Commit** `feat: live chat with SSE streaming and steering`.

### Task 8: Report panel (sources, notes, report, plan)

**Files:**
- Create: `src/lib/parse-sources.ts`, `src/components/SourcesTable.tsx`, `src/components/ReportView.tsx`; Modify: `src/components/ReportPanel.tsx`
- Test: `src/lib/parse-sources.test.ts`, `src/components/SourcesTable.test.tsx`

**Interfaces:**
- Consumes: `useChat().memoryFiles` (Task 7 — expose `memoryFiles: string[]`, relative paths, latest last) and artifact loading via `GET /api/memory/file` (Task 5).
- Produces:
  - `interface SourceRow { n: number; url: string; title: string; note: string; status: "queued" | "read" | "skipped" }`
  - `parseSources(sourcesMd: string, notesMd: string): SourceRow[]` — lines matching `^\\[(\\d+)\\] (\\S+) — (.+)$`; the captured remainder splits on the **first** ` — ` into title and note (a note-less line is valid). Status: `skipped` if the note contains `⏭` or `skipped`, `read` if `[n]` (same n) appears in notesMd, else `queued`. Malformed lines are skipped, never thrown.
  - `SourcesTable({ rows }: { rows: SourceRow[] })` — `Table` with `Badge` status column; row id `source-row-<n>`.
  - `ReportView({ markdown }: { markdown: string })` — react-markdown (`npm i react-markdown`) with `[n]` citation anchors that scroll to `#source-row-<n>`; a citation with no matching row renders as plain text, never a dead link.

- [ ] **Step 1: Failing tests** — parse: well-formed 3 rows; status derivation read/skipped/queued; malformed line ignored. SourcesTable renders url + badge per row.
- [ ] **Step 2: Verify fail → implement → verify pass. Wire ReportPanel**: `Tabs` (Plan | Sources | Notes | Report), artifacts fetched on mount and on a `memory` event mentioning them (via `GET /api/memory/file` with `projects/<slug>/<artifact>.md`; slug tracked in App state, set from the first research question — App owns `activeSlug: string | null`).
- [ ] **Step 3: Commit** `feat: report panel with sources table, notes, and cited report view`.

### Task 9: History palette, new research, reset

**Files:**
- Create: `src/hooks/useProjects.ts`, `src/components/HistoryCommand.tsx`; Modify: `src/App.tsx`, `src/components/ChatPanel.tsx`
- Test: `src/hooks/useProjects.test.ts`, `src/components/HistoryCommand.test.tsx`

**Interfaces:**
- Consumes: `GET /api/memory/index` (Task 5), `POST /api/session/reset` (Task 5), `useChat.send` (Task 7).
- Produces:
  - `interface ProjectEntry { slug: string; title: string; question?: string; created?: string; updated?: string; status?: string }` (extra fields tolerated)
  - `useProjects(): { projects: ProjectEntry[]; reload(): Promise<void> }`
  - `HistoryCommand({ open, onOpenChange, projects, onPick }: { …; onPick: (p: ProjectEntry) => void })` — `Command` in `Dialog`, ⌘K binding in App.

- [ ] **Step 1: Failing tests** — useProjects with mocked fetch: load + reload; HistoryCommand renders project titles and calls `onPick` on click.
- [ ] **Step 2: Verify fail → implement → verify pass. Wire App**: ⌘K opens palette; picking a project sets `activeSlug`, loads its artifacts, and calls `send("Resume project <slug>: continue from where it left off.")`; "New research" → `AlertDialog` confirm → `POST /api/session/reset`, clear chat state, `activeSlug = null`; "Reset session" button → same endpoint without clearing project view.
- [ ] **Step 3: Commit** `feat: history palette, new-research flow, session reset`.

### Task 10: E2E smoke, hardening, README

**Files:**
- Create: `README.md`; Modify: `server/index.ts` (serve `dist/` in production), `package.json` scripts if needed
- Test: none new (this task verifies)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: README** — run instructions (`npm run dev`, ports), the restart-after-agent-home-edit rule, how auth/Exa are inherited from the host pi config, the v1 safety posture (no approval gate; agent confined to agent-home), and the hardening list.
- [ ] **Step 2: Production path check** — `npm run build && npm start` → `http://localhost:3001` serves the built SPA and `/api/health` works.
- [ ] **Step 3: Real E2E (one research run, host auth)** — with `npm run dev`, ask: "Research: what are the top 3 cited differences between agent harnesses and agent loops? Keep it small — max 5 sources." Watch: status badges cycle, markers stream (including nested fetch markers if codemode batches), sources/report tabs fill, `done` shows usage. Then verify on disk: `agent-home/memory/projects/<slug>/` contains plan/sources/notes/report, and `index.json` lists the project. If the brain misbehaves, edit brain.md, **restart the server**, retry.
- [ ] **Step 4: Full suite green** — `npm test` and `npm run build` pass; commit `feat: README and production static serving`.
- [ ] **Step 5: Final review** — dispatch a fresh reviewer subagent on the whole diff (per requesting-code-review / verification-before-completion skills) before calling it done.
