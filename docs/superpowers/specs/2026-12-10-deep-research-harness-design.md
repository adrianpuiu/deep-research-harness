# Deep Research Harness — Design

**Date:** 2026-12-10
**Status:** approved (reviewer check resolved, see "Review resolutions")
**Project root:** `/Users/agp/Desktop/research` (currently empty)

## Intent and why

A local, single-user web app that turns a research question into a cited
report by driving a phased research loop — search, read, note-take,
synthesize — and *accumulates* knowledge across research sessions, so
follow-up questions build on prior work instead of starting from zero.

Built on the **pi coding agent SDK** (`@earendil-works/pi-coding-agent`) as
the harness and **shadcn/ui** as the frontend design system.

**Why this shape:** the user studied two harness talks (Kumar's
build-it-up, Schmid's tear-it-down) and wants the pattern embodied in an
app they own. The pi SDK already provides the loop, tools, sessions,
steering, MCP, and codemode — the parts Kumar says you buy. What the app
adds is the domain: the research brain (procedures, memory, skills) and
the face (chat + live progress + report panel). Accumulating memory is
the point of running this on pi instead of calling a hosted deep-research
API.

## Goals

- Type a research question in the browser → agent runs a **phased**
  research procedure (plan → search → read → notes → synthesize) →
  cited report, with **live progress** visible (current query, source
  being read) and **mid-run steering** ("go deeper on X", "skip Y").
- Research **persists as files** under `agent-home/memory/`: every
  project keeps `plan.md`, `sources.md`, `notes.md`, `report.md`.
- **Accumulation**: a memory index lets the agent find and reuse prior
  projects; cross-project facts live in `facts.json`; follow-ups extend
  past reports.
- Every factual claim in a report carries a citation to a numbered
  source; conflicts between sources are marked.
- Runs report their tool/call usage when finished (token and call
  counts), so cost is visible.

## Non-goals

- Multi-user, auth, deployment, horizontal scale. Local-first, one user.
- Durable execution / resumable runs across server restarts (files
  persist; a running turn does not). Can be bought later.
- A2UI generative UI (deferred — the SSE protocol is typed so an
  `{type:"a2ui",…}` event can be added without rearchitecting).
- Enforcing budgets in application code (v1: budgets are brain rules +
  visible usage; app-enforced caps are a later hardening step).

## Anti-goals

- **Fabricated or unsourced citations** — a report with invented sources
  is a failure even if it reads well.
- **Silent spend** — long unattended runs that bill without the user
  seeing usage.
- Becoming a general chatbot — the agent's job is research.

## Constraints

- Node 22 (`.nvmrc`, `engine-strict`), TypeScript, ESM.
- pi SDK **1.9.x**: verify exact `CreateAgentSessionOptions` /
  extension-factory signatures against
  `node_modules/@earendil-works/pi-coding-agent/dist/core/sdk.d.ts` at
  build time; docs drift.
- Auth: embedded session reuses the host's global pi login
  (`~/.pi/agent/auth.json`). Web search: **Exa MCP** already configured
  user-level on this machine (`~/.pi/agent/mcp.json`) —
  `createMcpExtension()` reads it; `session.bindExtensions()` connects
  on session start. No new keys required for v1.
- Model: whatever the host pi is configured with (steering away from
  picking a model in-app for v1).

## Approaches considered

1. **One-shot deep-research tool** (type question → report → history
   sidebar). Simpler memory, ship-fast. *Rejected:* loses continuity —
   the whole reason to own the harness is the accumulating brain.
2. **Accumulating knowledge base on the pi-agent-app pattern** (chosen).
   Agent-home = brain; memory = files; every project reusable; one-shot
   is a subset ("New research" = fresh project).
3. **UI over a hosted deep-research API** (OpenAI/Gemini). *Rejected:* no
   local memory ownership, no mid-run steering, no custom tools, per-run
   cost, and it abandons the point (owning the harness).

**Frontend tier** (second fork): chat app with fixed shadcn composition
(B) vs A2UI generative UI (C). **Picked B**, SSE payloads typed so C can
be added per-message later. **Server stack (builder's call, stated):**
Express + Vite React SPA rather than Next.js — the SDK runs in-process
in Express with zero bundler friction (Next would need
`serverExternalPackages`/tracing excludes and puts the SDK inside a
framework's request lifecycle); Vite is a first-class shadcn setup;
`vite dev` proxies `/api` to Express, production serves the built SPA
from Express. One process, one command.

## Review resolutions (builder-check, 2026-12-10)

1. **Mid-run questions end the turn** (not pause). A clarifying question or
   phase-cap ask is the assistant ending its turn; `prompt()` has resolved.
   The user's answer arrives as a **new `/api/chat` prompt** — project state
   lives in memory files, so continuation is natural. `/api/steer` is used
   only while a run is actively streaming. **`/api/followup` is cut** (dead
   weight). `done`/usage means "turn finished", not "report ready" —
   report readiness is `report.md` existing (memory event) plus the agent's
   summary. Status enum stays `thinking|searching|reading|writing|idle`;
   "awaiting input" is just `idle`.
2. **Per-source progress and codemode batching coexist**: the SDK emits
   `tool_execution_start`/`end` events for **nested** tool calls made inside
   a codemode script (`parentToolCallId` set — verified in
   `agent-session.d.ts`). The server forwards nested events, so the UI shows
   per-fetch markers while the model still makes one round-trip. Source
   badges are additionally **backfilled from `sources.md`/`notes.md` on
   memory events** (coarse fallback if a batch hides detail).
3. **Status is inferred server-side from tool names** (no brain
   cooperation): `mcp__exa__*` → `searching`; `bash`/fetch-ish MCP →
   `reading`; `write`/`edit` → `writing`; text-only deltas → `thinking`.
   `phase?` on tool events stays in the schema but is **unset in v1**.
   **Memory events come from `fs.watch` (recursive, debounced) on
   `agent-home/memory/`** — writes via bash or the write tool both trigger
   it.
4. **Tool-approval posture (v1: none — deliberate).** Local, single-user,
   agent's working directory is `agent-home` (nothing sandboxes the
   tools — they run with the user's privileges and environment);
   memory guardrails are brain rules; the server binds loopback and
   guards Host/Origin (final-review fix wave).
   No approval gate in v1. Hardening step (listed in build order): a
   `tool_call` extension hook (SDK `ToolCallEvent` handlers can veto) gating
   `bash`/`write`/`edit` behind an SSE ask + UI buttons.
5. **`done.usage` is server-computed and authoritative**: sum the SDK
   `Usage` from the run's assistant messages + count
   `tool_execution_start` events. Fields:
   `{modelCalls, toolCalls, inputTokens, outputTokens, cacheReadTokens}`.
   The brain's "est. tokens" self-report is **dropped** (redundant).

## The design

### 1. Shape

```
Browser (Vite React SPA + shadcn/ui)
   │  POST /api/chat    → SSE: text deltas, tool events, status, done
   │  POST /api/steer   → session.steer(text)
   │  POST /api/session/reset
Express server (server.ts) — embeds pi via SDK
   createAgentSession({
     cwd: agent-home,
     sessionManager: SessionManager.inMemory(),
     resourceLoader: DefaultResourceLoader with extensionFactories:
       [createMcpExtension(), createCodemodeExtension(),
        createToolSearchExtension()],
   })
   + settings override defaultTools: ["+codemode", "+tool_search"]
   + prompt-queue promise chain (serialize prompts)
   + session.bindExtensions() before first prompt (connects Exa)
agent-home/
├── AGENTS.md              orientation; "read brain/brain.md first"
├── brain/brain.md         the research procedure (below)
├── memory/
│   ├── index.json         [{slug, title, question, created, updated, status}]
│   ├── facts.json         {topic: [facts with source refs]}
│   ├── projects/<slug>/   plan.md, sources.md, notes.md, report.md
│   └── uploads/           pasted files (if any)
└── skills/
    └── web-research/SKILL.md   query patterns, source-quality
                                heuristics, citation format
```

### 2. The research brain (brain.md, as procedures)

Kumar's phase math applies (0.99¹²² ≈ 29% single-loop vs ~85% phased):
research runs are 30+ tool calls, so the brain runs **five phases** and
keeps intermediate state in **files** (survives compaction; the report
synthesizes from notes.md, not from a 90k-token conversation):

1. **Clarify & plan.** Restate the question; if genuinely ambiguous, ask
   one clarifying question **and end the turn** (the user's answer continues
   the project as a new message). Write
   `projects/<slug>/plan.md`: the question, sub-questions (3–7), search
   strategy, what "done" means. Register the project in `index.json`.
2. **Search.** Broad → narrow queries (Exa). Append candidates to
   `sources.md`: `[n] URL — title — one-line relevance note`. Cap ~15
   sources/phase; prefer primary/official sources; note skipped queries.
3. **Read & extract.** Fetch and read sources (curl via bash, or Exa
   crawl; batch with codemode when fetching several — Schmid's
   lesson: one script beats 10 round-trips). Append findings to
   `notes.md`: `[n] quote/paraphrase — the claim it supports`. Skip paywalled/dead
   sources with a marker, substitute when possible.
4. **Synthesize.** Cross-check claims across sources; conflicts get a
   "⚠ conflicting" note naming both sources. Write `report.md`:
   executive summary → findings by sub-question, every claim cited `[n]`
   → open questions → confidence notes. Update `index.json` status.
5. **Write back.** Extract durable cross-project facts → `facts.json`.
   End the turn with a short chat summary. (Usage is reported by the app,
   not self-estimated.)

**Memory rules** (stated in both AGENTS.md and brain.md): read
`index.json` + relevant `facts.json` entries at session start; check for
an existing project on the topic before starting a new one (follow-ups
extend, not duplicate); write back before the turn ends.

**Guardrails in the brain:** never rewrite AGENTS.md/brain.md without
double confirmation; no claims without citations; report when a phase
exceeds its cap **and end the turn with the question** (the user's next
message continues the project). No tool-approval gate in v1 (local,
single-user; see Review resolutions #4).

### 3. Server (server.ts)

Same skeleton as the pi-agent-app template, plus:

- **Extension factories** as in SDK example 14 (codemode, tool_search,
  MCP), settings override `defaultTools`.
- **SSE event schema** (typed, extensible — the A2UI escape hatch):
  - `{type:"text", delta}` — streamed assistant text
  - `{type:"tool", name, args?, phase?, summary?, toolCallId?}` /
    `{type:"tool_end", name, toolCallId?, isError?}` —
    drives live progress markers; **nested tool calls (parentToolCallId)
    are forwarded too** (per-fetch detail inside codemode batches);
    `args` truncated server-side to 200 chars for display, with a
    server-derived `summary` (query / fetched host / command) that
    survives truncation; `tool_end` updates the open row (final-review fix
    wave); `phase` remains reserved and unset in v1
  - `{type:"status", state:"thinking"|"searching"|"reading"|"writing"|"idle"}`
    — inferred from tool names (resolution #3)
  - `{type:"error", message}` / `{type:"done", usage}` — usage
    server-computed (resolution #5)
  - `{type:"memory", file}` — from `fs.watch` on `agent-home/memory/`
    (report panel refresh)
- **`/api/steer`** → `session.steer(text)` (only meaningful mid-run; the
  client routes sends by streaming state: streaming → steer, idle → chat).
- **Session policy:** one AgentSession for the app's lifetime
  (in-memory; the *knowledge* is the files, not the session);
  `/api/session/reset` disposes and recreates. Restart the server after
  editing agent-home.
- **Read endpoints for the report panel:** `GET /api/memory/index`
  (history list; recovers to `[]` on malformed JSON) and
  `GET /api/memory/file?path=…` (artifact content; path must resolve
  under `agent-home/memory/` or 400).
- Uploads (v1: text/URL pastes) land in `memory/uploads/`, path injected
  into the prompt.

### 4. Frontend (Vite + shadcn/ui)

Composition per the shadcn skill (no hand-rolled equivalents):

```
┌──────────────────────────────────────────────────────────────┐
│ Deep Research      [new research] [history] [reset session]  │
├───────────────────────┬──────────────────────────────────────┤
│ CHAT (MessageScroller│ REPORT PANEL (Resizable)              │
│  /Message/Bubble)    │ Tabs: Plan │ Sources n │ Notes │ Report│
│  you: question       │ ┌ Sources (Table) ──────────────────┐ │
│  ▸Marker: Searching  │ │ [1] title — domain   Badge: read  │ │
│    "agent harness"   │ │ [2] title — domain   Badge: queued│ │
│  ▸Marker: Reading 4/12                                      │
│  agent: summary      │ └───────────────────────────────────┘ │
│  Marker: usage report│ Report tab: rendered markdown report  │
│ [input…        ]     │ with [n] → source-row anchors         │
│ [send] [steer field] │                                      │
└───────────────────────┴──────────────────────────────────────┘
```

- Chat: `MessageScroller` (owns follow/anchoring/jump-to-latest),
  `Message`+`Bubble` rows, `Marker` for tool/phase events, `Attachment`
  if uploads arrive. Streaming text appends to the live bubble.
- Progress: `tool` SSE events → `Marker` rows (Skeleton while a fetch is
  in flight); `status` events → a `Spinner`+label in the header.
- Report panel: `Tabs` per artifact; sources as a `Table` (or `Card`
  list) with `Badge` state (queued/reading/read/skipped); report as
  markdown with citation anchors scrolling the source table; panel
  hidden on narrow screens (chat-only, artifacts behind a `Sheet`).
- Steering: the input box doubles as steer-while-running — send during
  an active run calls `/api/steer` (toggle shown via a small `Badge` on
  the send button), matching the SDK's steer vs follow-up semantics.
- History: `Command` palette (⌘K) over `index.json` entries → loads a
  project's artifacts into the panel + prompts the agent to "resume
  project X".
- New research: `AlertDialog` confirm ("start fresh project?"), clears
  chat, first message seeds the project.

### 5. Build order (for the plan, not binding here)

1. agent-home brain + skills → **test in terminal**
   (`cd agent-home && npx pi`) before any server/UI code.
2. Express + SSE + one session, minimal protocol (`text`, `done`).
3. Vite + shadcn chat shell consuming the protocol.
4. Tool/status/memory events + progress markers + report panel.
5. Steering + history + reset.
6. Harden: approval gate via `tool_call` extension hook (resolution #4),
   session-growth reset.

## What's left to the builder

- Exact Exa MCP tool names/exposures at runtime (inspect with
  `/mcp`-equivalent or `session.getActiveToolNames()`); adapt brain.md
  wording to the real names.
- SSE payload details (arg truncation for display; backpressure —
  Express default chunking is fine locally).
- Markdown rendering lib for the report (e.g. react-markdown) and the
  citation-anchor implementation.
- Whether `facts.json` starts as `{}` with a decided schema or is grown
  by the agent (v1: grown by the agent under a one-line schema rule in
  brain.md).
- Session-per-project vs single session (v1: single session + project
  files; revisit with `AgentSessionRuntime` only if context growth hurts).
- Test approach for server endpoints and the brain (per the plan skill).
