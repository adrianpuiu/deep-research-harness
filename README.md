# Deep Research

A local, single-user web app that turns a research question into a cited
report. An Express server embeds the [pi coding agent SDK](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
as a headless research agent — you chat with it in a browser, watch status
markers cycle through its file-backed phases (searching → reading → writing),
and the cited report assembles itself on disk in the agent's memory while you
watch. No cloud middleman: the server runs on your machine and the agent
thinks with your own pi credentials.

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

This is a local, single-user tool, and the v1 posture matches that:

- **No tool-approval gate.** The agent runs its tools without asking — the
  chat shows what it did (tool markers, nested markers for batched calls),
  but nothing waits on your approval.
- **The agent is confined to the `agent-home/` cwd.** Its working directory,
  memory, and skills all live there; it does not get the repo or your shell
  environment as a workspace.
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
