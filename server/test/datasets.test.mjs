// The reference library and cross-referencing: trust levels, tamper detection, the dimension prefilter,
// the G8 binding guard and the comparisons.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PRELAB_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "prelab-ds-"));
const D = await import("../datasets.mjs");
const E = await import("../engine.mjs");
const F = await import("../fixtures/pendulum.mjs");
const { RC_EX, RC_MODEL } = await import("../fixtures/rc.mjs");
const valsOf = ex => Object.fromEntries(ex.variables.filter(v => v.value != null).map(v => [v.symbol, v.value]));
const clone = o => JSON.parse(JSON.stringify(o));
const LIB = path.resolve(import.meta.dirname, "../../datasets");

test("library: trust levels come from verification and provenance, not from the label", () => {
  assert.equal(D.byId("R1-pendulum-exact").trust, "analytic-verified");
  assert.equal(D.byId("R1-pendulum-exact").verification.checks.length, 4);
  assert.equal(D.byId("D1-pendulum-bench").trust, "illustrative");
  assert.equal(D.COUNTS.has("illustrative"), false, "illustrative data never validates a model");
});

test("library: a changed CSV is detected by its pinned SHA-256", () => {
  const meta = JSON.parse(fs.readFileSync(path.join(LIB, "D1-pendulum-bench", "meta.json"), "utf8"));
  const csv = fs.readFileSync(path.join(LIB, "D1-pendulum-bench", "data.csv"), "utf8").replace("2.1493", "2.0064");
  assert.equal(D.prepare(meta, Buffer.from(csv), "library").trust, "tampered");
});

test("library: an analytic reference that misses its published values is not trusted", () => {
  const meta = JSON.parse(fs.readFileSync(path.join(LIB, "R1-pendulum-exact", "meta.json"), "utf8"));
  meta.expression = "2*pi*sqrt(L/g)"; // the small-angle formula: wrong at large amplitude
  assert.equal(D.prepare(meta, null, "library").trust, "unverified");
});

test("metadata validation catches unknown units and missing columns", () => {
  const errs = D.validateMeta({ schema: "prelab.dataset/0.1", id: "x", kind: "table", title: "x", provenance: { source: "x" }, columns: [{ name: "a", unit: "furlong", role: "independent" }, { name: "b", unit: "s", role: "measured" }] }, "a,c\n1,2\n");
  assert.ok(errs.some(e => /unknown unit/.test(e)));
  assert.ok(errs.some(e => /column b is not in data.csv/.test(e)));
});

test("prefilter: dimensions decide the shortlist", () => {
  const pf = D.prefilter(F.EXTRACTION, F.MODEL);
  assert.deepEqual(pf.candidates.map(c => c.card.id), ["R1-pendulum-exact", "D1-pendulum-bench"]);
  assert.ok(pf.candidates[0].card.sample_rows === undefined && pf.candidates[1].card.sample_rows.length === 3, "cards carry metadata and 3 sample rows, not the data");
  const rc = D.prefilter(RC_EX, RC_MODEL);
  assert.equal(rc.candidates.length, 0);
  assert.ok(rc.excluded.every(x => /dimension/.test(x.reason)), JSON.stringify(rc.excluded));
});

test("G8: a correct binding passes; missing conditions, wrong symbols and wrong dimensions fail", () => {
  for (const b of F.BINDINGS) assert.ok(D.checkBinding(b, F.EXTRACTION, F.MODEL).ok, b.reference);
  const noCond = clone(F.BINDINGS[1]); noCond.conditions = [];
  assert.ok(D.checkBinding(noCond, F.EXTRACTION, F.MODEL).rows.some(r => !r.ok && /condition L/.test(r.check)));
  const wrongY = clone(F.BINDINGS[1]); wrongY.y.symbol = "T0";
  assert.equal(D.checkBinding(wrongY, F.EXTRACTION, F.MODEL).ok, false);
  const wrongDim = clone(F.BINDINGS[1]); wrongDim.conditions[0].symbol = "m"; // a length bound to a mass
  assert.ok(D.checkBinding(wrongDim, F.EXTRACTION, F.MODEL).rows.some(r => !r.ok && /condition L/.test(r.check)));
  const noWhy = clone(F.BINDINGS[0]); noWhy.why = "";
  assert.equal(D.checkBinding(noWhy, F.EXTRACTION, F.MODEL).ok, false);
});

test("compare: the solver against the exact solution and against the bench data", () => {
  const vals = Object.assign(valsOf(F.EXTRACTION), { b: 0.002, L: 0.994, m: 0.5 }); // the scientist's edits
  const sys = E.compileModel(F.MODEL, F.EXTRACTION);
  const r1 = D.compare(F.BINDINGS[0], sys, F.MODEL, F.EXTRACTION, vals);
  assert.equal(r1.overrides.b, 0, "R1 is compared without drag, its own condition");
  assert.ok(r1.pass && r1.maxRelErr < 1e-9, String(r1.maxRelErr));
  const d1 = D.compare(F.BINDINGS[1], sys, F.MODEL, F.EXTRACTION, vals);
  assert.equal(d1.overrides.L, 1, "D1 was recorded at L = 1.000 m, whatever the scientist's L");
  assert.ok(d1.pass && Math.abs(d1.chi2N - 1) < 0.1, String(d1.chi2N));
  assert.equal(d1.counts, false);
});

test("uploads: the scientist's own CSV is trusted as theirs and pinned", () => {
  const meta = { id: "my-bench", title: "My bench", columns: [{ name: "a", quantity: "release amplitude", unit: "deg", role: "independent" }, { name: "T", quantity: "period", unit: "s", role: "measured", sigma: 0.01 }], fixed: [{ name: "L", quantity: "pendulum length", unit: "m", value: 1 }], provenance: { source: "lab notebook p. 12" } };
  const out = D.saveUpload(meta, "a,T\n10,2.01\n20,2.02\n30,2.04\n");
  assert.ok(!out.errors, JSON.stringify(out.errors));
  assert.equal(D.byId("my-bench").trust, "uploaded");
  assert.ok(D.saveUpload(meta, "a,T\n1,2\n").errors.some(e => /already exists/.test(e)));
});
