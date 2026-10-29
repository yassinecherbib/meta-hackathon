# Prelab server

The backend behind the six-phase pipeline. Node 20+, **no dependencies**, no database. It reads the
page's `CORE` (parser, solver, guards) straight out of `../index.html`, which it never modifies, and
serves that page unchanged behind a sign-in.

## Run it

```bash
cp .env.example .env        # then put the password after PRELAB_PASSWORD=
npm start                   # http://localhost:8787/
npm test                    # CORE self-tests + 24 server tests
```

Sign in with the account in `.env`. Without an AI provider (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`
empty) the server runs in **recorded** mode: the pendulum example goes through every stage, so the whole
API works without a key. Any OpenAI-compatible endpoint with tool calls and streaming switches it to
**live**.

## How it follows the page

| Page | API |
|---|---|
| 1 · Hypothesis | `POST /api/hypotheses` `{text}` · `GET /api/hypotheses` · `GET /api/hypotheses/:id` (with the phase status and "needs your attention") |
| 2 · Variables & assumptions | `POST …/:id/extract` (AI run) · `PATCH …/:id/extraction` `{values, reasons, approve}` |
| 3 · Equations & reasoning | `POST …/:id/model` (AI run) · `PATCH …/:id/model` `{equations: {E2: "…" or null}}` · `GET …/:id/guards` · `POST …/:id/chat` `{question}` |
| 4 · Simulation | `POST …/:id/simulate` `{values?}`: trajectory, measured values, claim, and the scene evaluated at up to 300 frames |
| 5 · Validation | `GET …/:id/references/candidates` · `POST …/:id/references` (AI run) · `PATCH …/:id/references` `{decisions}` · `POST …/:id/validate` `{sweep?}` |
| 6 · Verdict & report | `GET …/:id/report` · `POST …/:id/revise` `{kind: "domain" \| "tolerance" \| null}` · `POST …/:id/seal` |
| Evidence | `GET …/:id/trace` (trace matrix) · `GET …/:id/bundle` (run bundle) · `GET …/:id/audit` · `GET /api/audit` · `GET /api/selftests` |
| AI settings | `GET /api/status` · `GET /api/prompts` (what is sent to the model) · `GET /api/pipeline` |
| References | `GET /api/datasets` · `GET /api/datasets/:id` · `POST /api/datasets` `{meta, csv}` |
| Runs | `GET /api/runs/:id` · `GET /api/runs/:id/events` (Server-Sent Events) · `POST /api/runs/:id/stop` |

An AI stage returns `202` with a run; its events stream as `start`, `turn`, `token`, `step`, `tool`, `json`,
`candidates`, `guard`, `repair`, then `done`, `error` or `stopped`. Reconnect with `Last-Event-ID` to resume.

## Files

| File | What it does |
|---|---|
| `server.mjs` | HTTP routes, sign-in check, serves `index.html` and `public/login.html` |
| `config.mjs` | `.env` loader and settings |
| `auth.mjs` | One account from `.env`, in-memory session tokens (HttpOnly cookie or Bearer) |
| `core.mjs` | Loads `CORE` from `index.html` (read-only) |
| `units.mjs` | Seven SI base dimensions, prefixes, °C; dimensional analysis of expressions |
| `engine.mjs` | General measures, predictions, claims, sweeps, bisection, trajectories |
| `guards.mjs` | G1–G7 (G7 checks the scene) |
| `datasets.mjs` | Reference library, trust levels, prefilter, G8, comparisons ([how](../docs/datasets-and-cross-referencing.md)) |
| `llm.mjs` | OpenAI-compatible streaming client with retries; the recorded provider |
| `agent.mjs` | Tool-calling loop with the repair cycle |
| `prompts.mjs` | The system prompts and schemas each stage sends |
| `stages.mjs` | The AI stages: extract, model, references, chat |
| `report.mjs` | Phase status, simulation, validation, verdict, revisions, trace matrix, bundle, seal |
| `store.mjs` | One JSON file per hypothesis in `data/`, hash-chained `data/audit.jsonl` |
| `runs.mjs` | Run event logs and SSE |
| `tools/dataset-add.mjs` | Adds a curated reference to `datasets/` |
| `fixtures/` | The pendulum in the general format; an RC circuit for the tests |

## Schemas

| Schema | Written by | New fields compared with the page |
|---|---|---|
| `prelab.extraction/0.1` | AI, phase 2 | none (the page's format) |
| `prelab.reasoning/0.1` | AI, phase 3 | none |
| `prelab.model/0.2` | AI, phase 3 | `prediction`, `invariants`, general `measure`, `not_assumed`, expression `solver.duration` |
| `prelab.scene/0.1` | AI, phase 3 | the 2D view as data: shapes whose coordinates are expressions |
| `prelab.dataset/0.1` | curator | references (tables and closed forms) |
| `prelab.run/0.2` | server | the sealed run bundle |

## Not done yet

- **The page does not call the API yet.** Wiring `index.html`'s `AI.extract / reason / chat` to these
  endpoints, and drawing a general `prelab.scene`, changes the HTML file; that waits for your go-ahead.
- **AI provider:** blank until a key is chosen; nothing else changes when it is set.
- **Hosting:** binds to `127.0.0.1` by default; `HOST=0.0.0.0` opens it to the network.
- Second and third demo domains, more references, `RK45` and stiff solvers.
