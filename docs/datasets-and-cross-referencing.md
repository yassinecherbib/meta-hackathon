# Curated datasets and cross-referencing

How Prelab gets trusted data, and how a model is checked against it. Implemented in
`server/datasets.mjs` (library, prefilter, G8, comparison), `server/stages.mjs` (the AI's part) and
`server/tools/dataset-add.mjs` (curation).

## The rule everything follows

**The language model matches metadata; code handles numbers.** The AI never adds a dataset to the library,
never sees more than three sample rows, and never computes a residual, a χ² or a verdict. Its only job
in this step is the one thing code cannot do well: judging whether a reference describes *the same
physical situation* as the model, and saying which column means which symbol.

## 1 · Where the references come from

A reference is one folder in `datasets/`:

```
datasets/
  R1-pendulum-exact/meta.json            kind "analytic": a closed form + published spot checks
  D1-pendulum-bench/meta.json, data.csv  kind "table": measured values, σ, fixed conditions
```

There are three ways in, and each gets a different **trust level**:

| Way in | Trust level | Validates a model? |
|---|---|---|
| A curator adds it with `npm run dataset:add` (citation + curator required) | `curated` | yes |
| A closed form that reproduces its published spot checks when the server loads it | `analytic-verified` | yes |
| The scientist uploads their own CSV (`POST /api/datasets`) | `uploaded` | yes (it is their data, and the report says so) |
| Labelled illustrative (like D1, made for the demo) | `illustrative` | **no**: shown, never counted |
| A closed form that misses its spot checks | `unverified` | no |
| A CSV whose bytes no longer match the pinned SHA-256 | `tampered` | no, and excluded |

The trust level is **computed when the server loads the library**, not copied from the label: an analytic
reference earns `analytic-verified` only by reproducing its published values (R1 matches
Abramowitz & Stegun table 17.5 to about 10⁻¹¹), and a table loses its trust if its CSV changes.

### Curating a reference (what a person does)

1. Pick a source with a clear licence. Good sources for the kinds of claims Prelab tests:
   - **Closed-form solutions** from standard references, verified against published tables: Abramowitz &
     Stegun, the NIST Digital Library of Mathematical Functions (DLMF).
   - **Constants and property data**: CODATA (NIST), the NIST Chemistry WebBook, other government open data
     (NOAA, NASA). Check each source's terms; most US-government data is public domain, some is not.
   - **Measured experiments**: supplementary data of published papers and open repositories (Zenodo,
     Figshare, Dryad, OSF), usually CC-BY or CC0. Prefer data that states its uncertainty.
   - **Your own lab's measurements**, uploaded per hypothesis.
2. Write `meta.json` (schema `prelab.dataset/0.1`): what each column is (quantity, unit, role, σ), the
   **fixed conditions** it was recorded under (rod length, temperature, …), its assumptions, the provenance
   (source, citation, licence). For an analytic reference: the expression in Prelab's expression language,
   its inputs and output with units, its validity range, and 2–4 published spot checks.
3. Run the curation tool:
   ```bash
   npm run dataset:add -- --meta meta.json --csv data.csv --curator "Your Name"
   ```
   It validates every unit, checks that the CSV has the declared columns, runs the spot checks, pins the
   CSV's SHA-256 and records who curated it and when.
4. Commit the folder and open a pull request: the review is the second pair of eyes.

The AI is not part of curation. (A later improvement could let the AI *draft* `meta.json` from a paper's
table; a person would still sign it off and the spot checks would still have to pass.)

## 2 · Cross-referencing a model (what happens at run time)

`POST /api/hypotheses/:id/references` runs these four steps. Only step 2 uses the AI.

### Step 1 · Prefilter (code)

For the claim's **measured quantity** (the period T, in seconds) and the **swept variable** (the
amplitude θ₀, an angle), keep only references that have:
- a measured column (or analytic output) with the same dimension as T, and
- an independent column (or analytic input) with the same dimension as θ₀.

Dimensions come from the units (seven SI base dimensions), so "period in ms" matches "T in s", and a
temperature table never reaches a pendulum model. The survivors are ranked by tag overlap with the
hypothesis, overlap of their domain with the swept range, and trust. Each one becomes a **card**: metadata,
units, dimensions, fixed conditions, assumptions, provenance and three sample rows. Everything excluded is
listed with its reason (`GET /api/hypotheses/:id/references/candidates` shows the result without the AI).

### Step 2 · Bind (AI)

The AI gets the model summary (symbols, units, roles) and the cards, and must decide for **every** card:

- **bind it**:
  ```json
  { "reference": "D1-pendulum-bench",
    "x": { "name": "theta0_deg", "symbol": "theta0" },
    "y": { "name": "T_s", "symbol": "T" },
    "conditions": [ { "name": "L", "symbol": "L" }, { "name": "g", "symbol": "g" } ],
    "unmodelled": [ { "name": "rod_mass_ratio", "reason": "the model's rod is massless (A1); 3% shifts T well under σ" } ],
    "why": "Measured periods against the release amplitude: the same quantity and swept variable as the claim.",
    "caveats": [ "Illustrative data." ] }
  ```
- or **reject it with a reason** (a different system, a contradicting assumption, the wrong regime).

This is the judgement call: is a damped-pendulum table about *this* pendulum? Was the data taken under
conditions the model can reproduce? The AI must answer for each fixed condition: either bind it to a model
parameter, or declare it **unmodelled** with a reason, which becomes a caveat in the report.

### Step 3 · Check the binding: guard G8 (code)

Each binding is checked before it is accepted; failures go back to the AI to repair (the same loop as the
other guards):

| G8 check | Example of a failure it catches |
|---|---|
| The reference exists and is not broken or tampered | a CSV edited after curation |
| x is bound to the swept variable, with the same dimension | `theta0_deg` bound to `L` |
| y is bound to the claim's measured quantity, which the model measures | `T_s` bound to `T0` (the prediction, not the measurement) |
| Every analytic input is bound to a model symbol, dimensions equal | `g` left unbound |
| Every fixed condition is bound (dimensions equal) or declared unmodelled with a reason | the bench's rod length silently ignored |
| σ is available (otherwise the comparison is only qualitative) | a table without uncertainty |
| At least 3 reference points lie in the swept domain (tables), or the formula is valid over it (analytic) | data from 70°–90° for a claim up to 60° |
| The AI explained why the reference applies | an empty `why` |

Every card must be bound or rejected; a binding to anything not on the shortlist is refused.

### Step 4 · Compare (code)

`POST /api/hypotheses/:id/validate` runs the sweep and, for each accepted binding:

- **The reference's fixed conditions override the scientist's values, for this comparison only.** D1 was
  recorded at L = 1.000 m, so it is compared at L = 1.000 m even if the scientist's rig has L = 0.994 m;
  R1 assumes no drag, so it is compared with b = 0.
- **Tables:** the solver runs at every reference point inside the domain; for each,
  z = (observed − simulated) / σ. The model agrees if χ²/N ≤ 2.
- **Analytic:** the solver runs at every swept point and is compared with the closed form; it agrees if the
  largest relative error is below the reference's tolerance (10⁻⁶ for R1; the actual figure is about 10⁻¹²).

### The verdict

| Situation | Verdict |
|---|---|
| A guard fails | inconclusive |
| **No trusted reference** (curated, verified analytic or uploaded) agrees with the model | **inconclusive**: "no trusted reference validates the model" |
| A trusted reference disagrees with the model | inconclusive: "the model disagrees with a trusted reference" |
| The model is validated and the claim holds on the whole swept domain | supported |
| The model is validated and the claim fails somewhere | rejected (with the limit found by bisection) |

Illustrative data is shown next to the trusted references but never changes the verdict. A well-formed
model is not necessarily a *true* one; this is the step that ties it to reality, so Prelab will not call a
claim supported or rejected without it.

## What the scientist sees and controls

- The candidates and why each one was shortlisted or excluded.
- Each binding with the AI's `why`, its caveats and every G8 row.
- Accept or reject each binding (`PATCH /api/hypotheses/:id/references`), with the decision in the audit
  trail; the verdict is recomputed.
- Their own data: upload a CSV with its metadata; it is pinned and labelled `uploaded`.

## Limits and next steps

- **The library is small.** Two references today, both for the pendulum. Each new demo domain needs at
  least one trusted reference curated with it (for an RC circuit, the closed form V₀·e^(−t/RC) verified
  against a few hand-checked values is enough).
- **Large libraries.** The dimension prefilter is exact and stays cheap; for hundreds of references the
  ranking can add text similarity over the descriptions (an embedding index), without changing steps 2–4.
- **Two-variable references** (a table over amplitude *and* length) need bindings with more than one x;
  the format allows it, the comparison does not do it yet.
