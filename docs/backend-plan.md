# Backend plan

How Prelab goes from one recorded example to any hypothesis the scientist types. Written against
the current `index.html` (recorded mode) and the ideas proven in the reference project's `pipeline/`.

## Status

Built in `server/` ([how to run it](../server/README.md)), with two decisions that changed the plan:

- **`index.html` is not modified** until that is explicitly asked for. So milestone 3 (generalising the
  page) is done **on the server side only**: `prelab.scene/0.1`, general measures, predictions,
  invariants and references are implemented and tested in the server, and the simulate endpoint returns
  the scene evaluated frame by frame for a future front end. The page itself still runs its recorded demo.
- **The AI provider is blank** until a key is chosen; a recorded provider replays the pendulum through
  every stage, so the API is fully usable and tested without one.

| Milestone | State |
|---|---|
| 0 · Server skeleton, `.env`, status, SSE, CORE loaded from `index.html` | done |
| 1 · Live extract with the repair loop | done; runs on the recorded provider until a key is set |
| 2 · Live model with think / check_model / simulate / submit_model | done; same |
| 3 · General engine (scene, measures, predictions, invariants, references) | done server-side; page wiring waits |
| 4 · Second domain end to end | engine proven on an RC circuit in the tests; the demo domain comes later |
| 5 · Datasets, CSV upload, G8, live chat | done ([how cross-referencing works](datasets-and-cross-referencing.md)) |
| 6 · Hardening: golden set, RK45, SciPy worker | not started |

Sign-in is one account from `.env` (no database), as decided. Hosting comes later.

## The one-paragraph version

A small **Node** server (no dependencies) serves `index.html`, holds the LLM key, and runs three AI
stages: **extract** (hypothesis → `prelab.extraction` JSON), **model** (chain of thought → `prelab.model`
+ a new `prelab.scene` JSON), and **chat**. Each stage is a tool-calling loop. The AI's "terminal"
is not Python: its tools are **CORE itself** (the same parser, unit checker, solver and guards the
page runs), loaded on the server from `index.html`. That way the guards that reject a bad answer on
the server are the very guards the scientist sees, and a failed guard goes back to the AI to fix
itself. The page swaps `AI.extract / reason / chat` for streamed server calls; the solver, scene,
charts and validation keep running in the browser. The real cost is generalising the nine places
where the page is hard-wired to the pendulum (see [Frontend changes](#frontend-changes)).

## What carries over from the reference project

| Reference (`pipeline/`) | Prelab |
|---|---|
| Stdlib Python server, one dependency, serves the same `index.html` and injects `window.SPECS_MODE` | Node 24 server, zero dependencies, injects `window.PRELAB_MODE = "live"`. File and `/demo` stay recorded |
| OpenAI-compatible chat API, key only on the server, `.env` with base URL + model | Same: `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` |
| Tool-calling loop: `run_python`, `record_spec_change`, `submit_test_case`, `finish` | `think`, `check_model`, `simulate`, `submit_extraction`, `submit_model`, `finish` |
| Guards re-check every submission; failures go back to the model to correct itself | Same, with CORE's G1–G6 plus new scene and dataset guards |
| The AI's terminal is a sandboxed Python process | **No code execution at all.** The AI only writes expressions in CORE's safe language, so no sandbox is needed |
| Runs as an event log, polled with `?after=<seq>` | Same log, delivered by **Server-Sent Events** (resumable with `Last-Event-ID`) |
| Fair scheduler for shared AI workers, backoff on 429/5xx | Same idea, smaller: one queue, a per-run cap, retry 2 → 30 s |
| `data/store.json`, hash-chained audit trail | One JSON file per hypothesis in `data/`, the same hash chain the page already builds |
| Recorded demo data in the API's JSON shapes | Already true: the pendulum fixture becomes the first regression test |

## Why Node, not Python

- **One source of truth for the maths.** CORE already runs in Node (`test_core.cjs` loads it from
  `index.html`). In Python we would rewrite the parser, units, solver and guards and keep two copies in
  sync. The guards must give the server and the page the same answer.
- **Nothing to install.** `node:http`, `fetch` with streaming, `node:test`, all built in.
- **Where Python comes back later:** stiff ODEs, PDEs and stochastic models want SciPy. That becomes an
  optional solver worker behind the same `simulate` tool (phase 6), not the server.

## Architecture

```
 browser (index.html)                         server (server.mjs)                         LLM
 ───────────────────                          ───────────────────                         ───
 AI.extract(text) ──POST /api/hypotheses────▶ create hypothesis, start run "extract"
                  ◀─SSE /api/runs/:id/events── token · json · guard · repair · done ◀──── tool calls (streamed)
 scientist edits ──PATCH …/extraction───────▶ store edits, append audit
 AI.reason()     ──POST …/model─────────────▶ run "model": think → check_model → simulate → submit_model
                  ◀─SSE ─────────────────────── step · equation · tool · guard · done
 solver, scene, charts, sweep  (CORE in the browser, unchanged)
 report          ──POST …/seal──────────────▶ re-run guards + sweep with CORE, store sealed bundle
 AI.chat(q)      ──POST …/chat──────────────▶ answer with [E2] [A3] [S5] references, refs checked
```

### The AI stages

**1 · Extract** (one hypothesis → `prelab.extraction/0.1`)
- Tools: `submit_extraction(json)`, `finish`.
- Server guards on submit: JSON schema; every unit is in CORE's unit table (or a declared derived unit);
  every `quote` is verbatim in the hypothesis (G3); every value is inside its own range (G4); the claim
  names a measured quantity, a domain and a tolerance (or the stage returns *not yet testable* with
  questions for the scientist, shown on the Hypothesis screen).
- On a failed guard the report goes back as the tool result. At most 3 repairs; every attempt is
  visible in the run log.

**2 · Model** (approved extraction → `prelab.reasoning/0.1` + `prelab.model/0.1` + `prelab.scene/0.1`)
- Tools:
  - `think(step)`: one reasoning step (`{kind, title, text, eq?}`), streamed to the chain-of-thought panel as it is written.
  - `check_model(model)`: runs G1 symbols, G2 units, the new G7 scene guard, and returns the report.
  - `simulate(model, values, options)`: runs CORE's solver and returns the measured quantities and checks (G5 convergence, G6 conservation when the model declares an invariant). This is how the AI sanity-checks its own model, the way the reference AI used its terminal.
  - `submit_model(reasoning, model, scene)`: accepted only when G1–G7 pass; otherwise the report goes back.
- The prompt carries the rule that already shapes the demo: **never build into the model the
  approximation the claim is testing.** That approximation is flagged in the extraction (`critical: true`); the model
  must name it in a `not_assumed` list, and the equation cards show it so the scientist can check.
  (Proving mechanically that a model does not linearise is out of reach; this keeps it visible.)

**3 · Chat**
- Context: approved extraction, reasoning, model, latest guard and validation results.
- Output: text with `{sym}` and `[E2] [A3] [S5] [G5] [R1]` references (the format `richText` renders today).
  Guard: every cited id exists; unknown ids are stripped and logged.

### New and changed schemas

**`prelab.scene/0.1`** (new): the 2D view as data, so it works for any system. Coordinates are
expressions in SI units over the model's symbols, evaluated each frame with CORE's compiler.

```json
{ "schema": "prelab.scene/0.1", "frame": { "width": "2.4*L", "origin": ["0", "0"] },
  "objects": [
    { "id": "rod",   "shape": "line",   "from": ["0", "0"], "to": ["L*sin(theta)", "-L*cos(theta)"] },
    { "id": "bob",   "shape": "circle", "at": ["L*sin(theta)", "-L*cos(theta)"], "r": "0.05" },
    { "id": "vel",   "shape": "arrow",  "at": ["L*sin(theta)", "-L*cos(theta)"], "vec": ["L*omega*cos(theta)", "L*omega*sin(theta)"], "per_s": 0.1 },
    { "id": "arc",   "shape": "angle",  "center": ["0", "0"], "from": "-pi/2", "to": "theta - pi/2", "label": "theta" },
    { "id": "ghost", "shape": "circle", "at": ["L*sin(theta0)", "-L*cos(theta0)"], "style": "dashed" }
  ] }
```

- Shapes: `point line circle rect arrow angle spring trace label`, plus non-spatial ones for systems
  without geometry (a cooling cup, an RC circuit, a population): `gauge bar fill heat`.
- Variables keep their `objects: [...]` list, so the two-way tracing works unchanged.
- **G7 scene guard:** every expression parses, uses only defined symbols, and coordinates have
  dimension *length* (CORE's `dims` already does this); every `objects` id in the extraction exists.

**`prelab.model/0.1`** (extended)
- `measure`: generic methods instead of the hard-wired period: `period(of)`, `value_at(of, t)`,
  `max(of)`, `min(of)`, `first_crossing(of, level)`, `steady_state(of)`, `integral(of)`.
- `prediction`: the formula under test as an expression (today the small-angle ghost is hand-coded).
- `invariants`: optional conserved quantities for G6 (today it looks for `E` and `W` by name).
- `solver.method`: `RK4` (today), later `RK45` (adaptive with event location) and `implicit` (stiff).

**`prelab.reference/0.1`** (new): what the model is validated against.

| Kind | Example | Trust label in the UI |
|---|---|---|
| `curated` | A dataset shipped in `data/datasets/` with source, licence and units | trusted |
| `uploaded` | CSV the scientist uploads, columns mapped to variables | scientist's data |
| `analytic` | A closed form the AI proposes (like R1) | **unverified** until the scientist confirms it, or it is in the curated library |

Each reference binds its columns to model symbols with units and σ. **G8 dataset guard:** units match
the bound symbols (with conversion), σ is present or the fit is marked qualitative, and the swept
range overlaps the claim's domain.

## API

All JSON. Writes need the session token when `PRELAB_PASSWORD` is set (as in the reference).

| Method | Path | What it does |
|---|---|---|
| GET | `/` · `/demo/` | The page, in live mode or recorded mode |
| GET | `/api/status` | Model, key configured, queue length, CORE self-tests |
| POST | `/api/hypotheses` | `{text}` → `{id}`, starts the `extract` run |
| GET | `/api/hypotheses/:id` | Everything stored for one hypothesis |
| PATCH | `/api/hypotheses/:id/extraction` | Scientist's value edits, assumption decisions, approval |
| POST | `/api/hypotheses/:id/model` | Starts the `model` run (needs an approved extraction) |
| PATCH | `/api/hypotheses/:id/model` | Equation edits (re-checked by the guards) |
| POST | `/api/hypotheses/:id/chat` | `{question}` → streamed answer |
| POST | `/api/hypotheses/:id/seal` | Re-runs guards and sweep on the server, stores the sealed bundle |
| GET | `/api/runs/:id/events` | SSE: `token json step equation tool guard repair done error` |
| POST | `/api/runs/:id/stop` | Stop a run |
| GET / POST | `/api/datasets` | List curated + uploaded datasets; upload a CSV |
| GET | `/api/audit` | Hash-chained trail |

## Frontend changes

The screens stay; the data feeding them gets general. Each item below is pendulum-specific today.

| Today (`index.html`) | Becomes |
|---|---|
| `AI.extract / reason / chat` return the recorded JSON | Live: POST, then read the SSE stream into the same callbacks (`onText`, `onStep`). Recorded stays for `file://` and `/demo` |
| `AI.matches(/pendul/)` gate | Gone in live mode |
| `OBJECTS` table and `sceneSvg()` / `frame()` draw a pendulum | A generic renderer for `prelab.scene` (shapes above), using `CHARTS`-style scaling |
| `SLIDERS` lists θ₀, L, m, b | Built from variables with a `value` and a `range` (`parameter`, `swept`) |
| Readouts `t θ ω T` | The state variables plus the measured quantity |
| `periodAt()` and `measure: "theta"` | `measureAt(sys, …, sweepValue)` driven by `model.measure` |
| Small-angle ghost `θ₀·cos(2πt/T₀)` | `model.prediction` evaluated over time, drawn when present |
| G6 looks for `E` and `W` | `model.invariants` |
| Validation uses `exactPeriodRatio` and `DATASETS.D1` | Loops over `prelab.reference` entries; chart series and residuals built from their bindings |

The pendulum's recorded JSON is rewritten in the general format and becomes the regression fixture: the
demo must look and behave exactly as now.

## Storage and security

- `data/hypotheses/<id>.json`: text, extraction, edits, reasoning, model, scene, runs, sealed bundles.
- `data/datasets/`: curated CSVs with a `.meta.json` each (source, licence, units, σ).
- `data/audit.log`: one line per event, SHA-256 chained.
- The LLM key never reaches the page. No AI-written code runs anywhere: every AI output is either JSON
  or an expression in CORE's language, which has no I/O.
- Optional `PRELAB_PASSWORD`: sign-in hands out a session token; without it, the server is for a trusted
  local network only (same rule as the reference).

## Testing

- **Unit:** `node --test` on the server modules; `test_core.cjs` keeps covering CORE.
- **Replay:** every LLM exchange can be saved as a fixture (`data/fixtures/*.jsonl`); `LLM_MODE=replay`
  serves them, so the whole pipeline is tested offline and deterministically.
- **Golden hypotheses** with known answers, run nightly against the live model, tracking guard pass rate,
  repairs per stage and verdict accuracy:

| Hypothesis | System | Known answer |
|---|---|---|
| Pendulum period within 1% up to 60° | nonlinear ODE | rejected, limit 22.8° |
| A baseball's range drops < 10% with air drag | projectile, quadratic drag | rejected |
| Coffee cools from 90 to 60 °C in under 10 min | Newton cooling | depends on h·A; tests parameter questions |
| An RC circuit reaches 99% charge after 5τ | linear ODE | supported (99.3%) |
| A logistic population never overshoots K | logistic ODE | supported |

## Milestones

| # | Deliverable | Done when |
|---|---|---|
| 0 | `server.mjs` skeleton: serves the page with `PRELAB_MODE`, `.env`, `/api/status`, SSE plumbing, CORE loaded from `index.html` | Status shows 19/19 self-tests on the server |
| 1 | Live **extract** with the repair loop; page streams the JSON into the existing panel | The pendulum hypothesis gives an extraction that passes G3/G4 with no hand edits |
| 2 | Live **model** with `think / check_model / simulate / submit_model` | The pendulum model passes G1–G6 and gives the 22.8° verdict end to end |
| 3 | **Generic frontend**: scene renderer, sliders, measures, predictions, invariants, references; pendulum fixture rewritten | The recorded demo looks and behaves as before; `test_core.cjs` and the tour run pass |
| 4 | Second domain end to end (projectile with drag), G7 scene guard | A hypothesis never seen before runs to a verdict with a scene that makes sense |
| 5 | Datasets: curated library + CSV upload + G8; chat live | The scientist uploads a CSV, binds its columns, and sees χ² against it |
| 6 | Hardening: replay fixtures, golden set, auth, `RK45` with event location, optional SciPy worker | Golden set green on the chosen model; a stiff example runs |

Milestones 0–2 make the existing demo live. Milestone 3 is the biggest single piece and can run in
parallel with 1–2 once the schemas are fixed.

## Risks

- **Consistent but wrong physics.** The guards prove the model is well-formed, not true. The backstop
  is validation against trusted data, so the UI must never call a verdict *supported* or *rejected*
  without at least one trusted or scientist-supplied reference; otherwise it is *inconclusive (no data)*.
- **Small open models and strict JSON.** Tool-call submissions are more portable than JSON-schema
  response formats; keep the schemas flat, and let the repair loop do the rest. Measure repairs per stage.
- **Not every hypothesis is an ODE.** v1 covers ODE systems and algebraic sweeps. PDEs, agent-based and
  stochastic models get an honest *not supported yet* from the extract stage.
- **Analytic references written by the AI** can be wrong in the same way as the model; they stay
  labelled *unverified* until confirmed.

## Decisions needed

1. **LLM provider and model.** Any OpenAI-compatible endpoint with tool calls and streaming works.
   Which one does the hackathon use or require?
2. **Second and third demo domains.** The plan suggests projectile with drag, then RC or cooling.
3. **Hosting.** A laptop on the venue Wi-Fi (as the reference did) or a small VM.
4. **Sign-in.** Needed for the demo, or local-only?
