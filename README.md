# Prelab

*Run the experiment before the experiment.*

A scientist writes a hypothesis in plain words. Prelab turns it into a simulation and tells them, before
they spend weeks and thousands on a rig, whether the claim survives:

1. **Hypothesis**: plain words, with the numbers that make it testable.
2. **Variables & assumptions**: the AI returns JSON (`prelab.extraction/0.1`): the claim, every variable
   with a symbol, unit, role, definition, value, range and source sentence, and every assumption,
   explicit or implicit. The scientist edits any value and approves.
3. **Equations & reasoning**: the AI reasons step by step (`prelab.reasoning/0.1`, visible) and writes the
   governing equations as expressions over the declared symbols only (`prelab.model/0.1`).
   Six deterministic guards check them: symbols defined, units consistent, quotes verbatim, values
   physical, solver converged, energy conserved.
4. **Simulation**: a numerical solver (RK4), not the language model, integrates the equations. The 2D scene,
   the time plots and the phase portrait are driven by the result. Every value is live.
5. **Validation**: the solver sweeps the claim's domain and is compared with trusted data (an exact
   closed-form solution and a bench dataset). The point where the claim breaks is found by bisection.
6. **Verdict & report**: supported, rejected or inconclusive; revised hypotheses computed from the sweep
   and retested in one click; a SHA-256-sealed run bundle.

**Every equation traces back to its objects, and vice versa.** Click any symbol, equation, scene object,
assumption, guard, dataset or result: the trace drawer shows where it came from (the sentence, the AI's
JSON, the scientist's edit) and everything that uses it. Hovering lights up the same variable in the text,
the table, the JSON, the equations and the 2D scene at once.

## Open it

Double-click `index.html`. Everything runs offline: no build step, no server, no backend. Fonts come
from Google Fonts when online; otherwise system fonts are used.

The worked example is a pendulum timing hypothesis: *a 1 m pendulum's period stays within 1% of
2π√(L/g) for any swing up to 60°*. The AI flags the hidden small-angle assumption, the solver shows the
claim breaks at 22.8°, and at 60° the period is 7.3% off.

## Guided demo

| Key | What it does |
|---|---|
| **D** or the **Demo** button | Start: 3 slides, 15 steps in the app, a closing slide |
| **→** / **Space** · **←** | Next / previous beat |
| **P** | Narrator window: script, timing, next beat, remote next/back (allow pop-ups) |
| **T** | Text only: hide the step controls |
| **Esc** | End the demo |
| `index.html#demo=9` | Open the demo at beat 9 (1–19), for rehearsing |

A visible cursor plays every click on the real controls: it types the hypothesis, edits the rod length and
the bob mass, approves, asks the AI why, runs the solver, drags the amplitude slider, sweeps, and retests
the revised claim. Each step sets up its own state, so stepping back and deep links are safe.

## What's real and what's recorded

| Real, computed in the page | Recorded or illustrative |
|---|---|
| Expression parser, unit and dimension checker, RK4 solver, period detection, bisection | The AI's JSON, chain of thought and chat answers for the worked example (in the exact shapes a backend will return) |
| The six guards, re-run on every edit (including edits to the equations themselves) | The bench dataset D1 (labelled *illustrative* in the UI) |
| The exact reference R1: complete elliptic integral by the AGM, checked against Abramowitz & Stegun | |
| Verdict, threshold, revised hypotheses, run bundle and its SHA-256 seal | |

Any other hypothesis shows a notice: analysing it needs the live backend, which is not built yet.

## Source structure

`index.html` is one file:

1. **Design tokens and CSS**: colours, type and spacing on `:root`, light and dark modes.
2. **CORE** (between `/*CORE-START*/` and `/*CORE-END*/`): parser, units, solver, guards, SHA-256, the
   recorded example and the datasets. No DOM access, so it runs in Node.
3. **APP**: state, screens, the trace drawer, hover tracing, charts and the 2D scene. The AI layer is
   `AI.extract()`, `AI.reason()` and `AI.chat()`; a backend that returns the same JSON replaces only these.
4. **TOUR**: slides, steps, spotlight, cursor, captions and the narrator window.

## Tests

```bash
node test_core.cjs
```

Runs the 19 self-tests in Node: parsing, unit errors caught, K(k) against the published table, the solver
against the exact period from 1° to 90°, the 1% limit, the guards (including a paraphrased quote and a unit
slip that must fail) and SHA-256. The same tests run in the page under **Evidence → Solver self-tests**.

## Backend

`server/` is the backend for the same six phases and Evidence views (Node, no dependencies, no
database). It reads `CORE` out of `index.html` without changing it, serves the page behind a simple
sign-in, and runs the AI stages (recorded until an AI provider is configured). See
[server/README.md](server/README.md), the [backend plan](docs/backend-plan.md) and
[how curated datasets and cross-referencing work](docs/datasets-and-cross-referencing.md).

```bash
cp .env.example .env
npm start
```
