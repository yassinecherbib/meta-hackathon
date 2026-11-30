# Prelab

**A hypothesis-to-simulation workbench for scientific experiments.** Start with a claim in plain language, inspect the variables and assumptions it depends on, then test it with a numerical model.

## Try the pendulum experiment

Open [`index.html`](index.html) in a browser. The static demo runs directly from the file. Press **D** to start the guided tour, **→** or **Space** to advance, and **Esc** to exit.

> A one-meter pendulum’s period stays within 1% of the small-angle formula for swings of up to 60°.

The worked example runs a fourth-order Runge–Kutta (RK4) simulation, checks it against the exact nonlinear pendulum solution, and uses bisection to locate the 1% threshold at about **22.8°**. Inspect an equation, scene object, or result to trace it back to the source sentence, model assumption, or edit that shaped it.

## From claim to evidence

```mermaid
flowchart LR
    H["Hypothesis"] --> E["Variables and equations"]
    E --> S["Guards and simulation"]
    S --> V["Sweep and references"]
    V --> R["Verdict and run bundle"]
```

- **Structured AI stages** extract variables and assumptions, propose equations, and support reference selection in the server pipeline.
- **Deterministic checks** cover declared symbols, dimensions, source quotes, physical bounds, solver convergence, and applicable invariants.
- **Validation** compares simulation output with a closed-form reference and a clearly labeled illustrative dataset. Sweeps help show where a claim stops holding.
- **Traceable reports** tie inputs, equations, checks, and results together. The run bundle includes a SHA-256 seal.

## Run the Node.js API

The browser demo plays back the example’s AI responses and computes the simulation locally. The standalone API implements the stages independently, with a recorded pendulum mode and optional live AI via an OpenAI-compatible provider. The browser demo and API can each be exercised on their own.

Use **Node.js 20+**. From the repository root.

```bash
cp .env.example .env
# Set PRELAB_PASSWORD in .env.
npm start
```

Open [http://localhost:8787](http://localhost:8787) and sign in with the values in `.env`. To exercise the API, follow the endpoints and request shapes in the [server guide](server/README.md). For live AI stages, set `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`. The server uses local JSON files for hypotheses and an audit log.

Run `npm test` to check the solver, validation logic, and server API.

[API and schemas](server/README.md) · [Reference datasets](docs/datasets-and-cross-referencing.md) · [Standalone demo source](index.html)
