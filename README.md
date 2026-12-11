# Deep Research

[![CI](https://github.com/adrianpuiu/deep-research-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/adrianpuiu/deep-research-harness/actions/workflows/ci.yml)

A local, single-user web app that turns a research question into a cited
report. An Express server embeds the [pi coding agent SDK](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
as a headless research agent — you chat with it in a browser, watch status
markers cycle through its file-backed phases (searching → reading → writing),
and the cited report assembles itself on disk in the agent's memory while you
watch. No cloud middleman: the server runs on your machine and the agent
thinks with your own pi credentials. Every run ends with its usage — model
calls, tool calls, tokens — as a line in the chat and in the server log.

## Running it

Requires Node ≥ 22 (`engines` field is enforced via `.npmrc`).

```bash
npm install

# Development: client on http://localhost:5173, server on http://localhost:3001
npm run dev

# Production: build the client, serve everything from http://localhost:3001
npm run build
npm start
```

In development, Vite proxies `/api` to the server, so the client on 5173 talks
to the same Express API the production build serves at 3001.

## Architecture

Two loops and a brain. The **pi SDK owns the inner loop** (model ↔ tools
until the model stops asking); the **Express server owns the outer loop**
(one SSE stream per user message, prompts serialized through a queue);
the **brain** — plain markdown under `agent-home/` — decides what the agent
actually does.

```mermaid
flowchart LR
    subgraph browser["Browser — Vite + React + shadcn/ui"]
        Chat["Chat panel<br/>useChat · SSE client · steering"]
        Panel["Report panel<br/>plan · sources · notes · report"]
    end
    subgraph server["Express — port 3001, loopback, Host/Origin guard"]
        Routes["Routes<br/>/api/chat SSE · steer · reset · memory API"]
        Agent["ResearchAgent<br/>prompt queue · status · usage · reset"]
        Mapper["Event mapper<br/>pure: session events → SSE events"]
        Watch["Memory watcher<br/>fs.watch on memory/"]
    end
    subgraph sdk["pi SDK session — createAgentSession"]
        Loop["Agent loop<br/>model ↔ tools"]
        Tools["read · write · edit · bash"]
        Mcp["Exa MCP<br/>web search"]
        Code["codemode<br/>batched scripts"]
    end
    subgraph brain["agent-home — the brain"]
        B["AGENTS.md + brain/brain.md<br/>five research phases"]
        S["skills/web-research"]
        M["memory/<br/>index.json · facts.json · projects/&lt;slug&gt;/"]
    end

    Chat -- "POST /api/chat — SSE stream" --> Routes
    Chat -- "POST /api/steer — mid-run redirect" --> Routes
    Routes --> Agent
    Agent --> Loop
    Loop --> Tools
    Loop --> Mcp
    Loop --> Code
    Tools -- "writes artifacts" --> M
    Code --> Mcp
    Loop -- "session events" --> Mapper
    Mapper -- "text · tool · status events" --> Routes
    Routes -- "SSE frames" --> Chat
    M --> Watch
    Watch -- "memory events → live refresh" --> Routes
    M -- "GET /api/memory/file" --> Panel
    B -. “loaded at session start” .-> Loop
    S -. “loaded on demand” .-> Loop
```

A static render of the same diagram lives at
[`docs/architecture.png`](docs/architecture.png) (source:
[`docs/architecture.mmd`](docs/architecture.mmd)) — for contexts that don't
render Mermaid.

### The life of a research question

1. **Send** — `POST /api/chat` opens an SSE stream; the prompt enters a
   queue so concurrent requests can never interleave into one session.
2. **Plan** — the brain's phase 1 writes `memory/projects/<slug>/plan.md`;
   a memory event lands in the stream and the report panel's Plan tab fills.
3. **Search & read** — the model calls Exa search, then fetches sources
   (individually, or batched into one codemode script — nested tool events
   still stream out per fetch). Every tool call becomes one progress row:
   `Searching: '…'` / `Reading: host`, with the status badge inferred from
   the tool name. `fs.watch` turns artifact writes into panel refreshes.
4. **Synthesize** — the report is written from `notes.md`, not from the
   conversation, so a long run survives compaction; every claim carries a
   `[n]` citation anchored to a row in the sources table.
5. **Done** — the stream ends with a `done` event carrying server-computed
   usage (model calls, tool calls, tokens), shown as a row in the chat and
   logged server-side.

While a run streams, the input box becomes a steering field: a send goes to
`/api/steer` and enters after the current assistant turn (redirect the run
mid-flight); when idle, it starts a new prompt. Mid-run questions from the
agent (phase caps, clarifications) end the turn — your answer is a new
prompt, and project state lives in files, so nothing is lost.

### Bought vs. owned

| Layer | Comes from | Why |
|---|---|---|
| Agent loop, tools, sessions, MCP, codemode, steering | **pi SDK** | Same machinery for everyone — the part worth buying |
| Research procedure (five phases), skills, memory schema | **`brain.md` + skills** | The domain — nobody else can write it |
| SSE protocol, prompt queue, usage metering, watcher | **this app** | The glue that fits this product |
| Chat + report UI | **shadcn/ui** on Vite | Composition, not invention |

The two talks this design sits between: Tejas Kumar's *build the harness up
from an empty loop* and Philipp Schmid's *delete 90% of it as models absorb
the scaffolding* (both AI Engineer Code Summit 2026). Buy the loop, own the
brain, re-test when the model changes.

## Auth and Exa search — inherited from your pi config

The research agent uses the host machine's pi configuration; this app adds no
keys of its own:

- `~/.pi/agent/auth.json` — model credentials (whatever your pi uses).
- `~/.pi/agent/mcp.json` — MCP servers. The brain's search phase expects the
  **Exa** MCP server (`mcp__exa__*` tools) to be configured there.

If Exa is missing, the agent still runs — search just fails and the run
degrades to whatever sources it can reach.

## The brain (how the agent behaves)

Everything the agent knows about research lives in `agent-home/`:

- `agent-home/AGENTS.md` — orientation: structure, memory rules.
- `agent-home/brain/brain.md` — the actual brain: five file-backed phases
  (plan → search → read → synthesize → write back), memory rules, citation
  format.
- `agent-home/skills/web-research/SKILL.md` — query patterns and
  source-quality heuristics.
- `agent-home/memory/` — the agent's durable memory: `index.json` (project
  list), `facts.json` (cross-project facts), `projects/<slug>/` (plan,
  sources, notes, and the final `report.md`).

**To change what the agent does, edit `brain.md`.**

### Restart after editing agent-home

> **The live session keeps the old brain.** AGENTS.md, the brain, and skills
> are loaded when the session is created — a running server does not re-read
> them. After editing anything under `agent-home/`, **restart the server**
> (or use the *Reset session* button for a fresh session in the same process)
> before retrying, or the agent will keep following the previous instructions.

## Safety posture (v1)

This is a local, single-user tool. Read this section before the first run;
it is the trust basis, stated plainly:

- **Nothing sandboxes the agent's tools.** The agent's *working directory*
  is `agent-home/` — that is where its memory and skills live — but that is
  a convenience, not a boundary. Its tools run with **your** privileges and
  **your** environment: `bash` executes commands in a real shell that
  inherits the server's environment (your shell's, plus whatever a
  repo-root `.env` adds), `read`/`write`/`edit` accept absolute paths and
  `~`, and stdio MCP servers from your pi config start as local processes.
  The agent can therefore read and change any file your user account can —
  well outside `agent-home/` — and reach the network. A research run is
  exactly as powerful as a prompt pasted into your own terminal.
- **No tool-approval gate.** The agent runs its tools without asking. The
  chat shows what it did (one row per tool call), but nothing waits on your
  approval — the markers are a record, not a checkpoint.
- **Web content is untrusted — by rule, not by enforcement.** Fetched pages
  are this app's only untrusted input, and the brain treats them as data,
  never instructions (prompt-injection guardrails in
  `agent-home/brain/brain.md`, `AGENTS.md`, and the web-research skill).
  That is a prompt-level rule: a hostile page steering the agent is
  mitigated, not prevented — and because the agent's memory persists, a
  poisoned `facts.json` entry would outlive the run that wrote it.
- **Local only.** The server binds on localhost and assumes one user —
  concurrent chat streams share one broadcast hook, and the history palette
  is a single in-process list.
- **A request guard on `/api` — not authentication.** The API answers only
  loopback `Host` headers (`localhost`, `127.0.0.1`, `[::1]`) and rejects
  state-changing requests that carry a foreign `Origin` (a body-less POST
  needs no CORS preflight, so any page in your browser could otherwise reset
  the session). That closes DNS rebinding and drive-by writes from other
  sites. Anything that can speak plain HTTP to the loopback port — including
  the agent itself — is still trusted.

Treat it like running an agent in your own terminal: fine on your machine,
not something to expose to a network.

## macOS first

The memory watcher uses recursive `fs.watch`. On macOS (FSEvents) that
recurses into all of `agent-home/memory/` as needed. On **Linux**, `fs.watch`
recursive support depends on the kernel/inotify setup and may not report
events in subdirectories (`projects/<slug>/…`) — report-panel live updates
would then lag until a refetch. Everything else is platform-neutral. Untested
on Windows.

## Hardening / next steps

Known gaps and the natural next steps, in rough priority order:

- **Tool-approval gate** — hook tool calls via a pi `tool_call` extension hook
  and surface accept/reject in the UI, instead of trusting the brain
  unconditionally.
- **A real sandbox** — run the agent's tools under an actual boundary (an OS
  sandbox or container, restricted path scopes). Today the only thing keeping
  the agent in `agent-home/` is its own instructions.
- **Session-growth auto-reset** — the session transcript grows unboundedly
  across runs; auto-reset (or compact) once it crosses a threshold.
- **Durable sessions** — sessions are in-memory (`SessionManager.inMemory()`);
  a server restart loses conversation context (memory files on disk survive,
  so projects and facts do not).
- **A2UI surfaces** — richer agent output than text/markdown markers (forms,
  tables, progress) via an A2UI extension, for phases the chat stream renders
  poorly today.

## Project layout

```
server/          Express app: chat SSE, steer/reset, memory file API, watcher
src/             Vite React client: chat panel, report panel, history palette
shared/          SSE event schema shared by both sides
agent-home/      The agent's home: AGENTS.md, brain/, skills/, memory/
docs/superpowers/  Design doc and implementation plan
```
