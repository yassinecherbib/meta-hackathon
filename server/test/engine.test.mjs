// The general engine and guards: units, the pendulum fixture against CORE, and a second system (an RC
// circuit) that shares no code path with the pendulum, to prove nothing is pendulum-specific.
import test from "node:test";
import assert from "node:assert/strict";
import { CORE } from "../core.mjs";
import * as U from "../units.mjs";
import * as E from "../engine.mjs";
import { guardModel, guardsPass } from "../guards.mjs";
import * as F from "../fixtures/pendulum.mjs";
import { RC_TEXT, RC_EX, RC_MODEL, RC_SCENE } from "../fixtures/rc.mjs";

const valsOf = ex => Object.fromEntries(ex.variables.filter(v => v.value != null).map(v => [v.symbol, v.value]));
const clone = o => JSON.parse(JSON.stringify(o));

test("units: parsing, prefixes, compounds, affine", () => {
  assert.deepEqual(U.parseUnit("m/s²").d, [0, 1, -2, 0, 0, 0, 0]);
  assert.deepEqual(U.parseUnit("kg·m/s^2").d, U.parseUnit("N").d);
  assert.equal(U.parseUnit("km").f, 1000);
  assert.equal(U.parseUnit("ms").f, 1e-3);
  assert.deepEqual(U.parseUnit("Ω*F").d, U.parseUnit("s").d);          // RC is a time
  assert.ok(Math.abs(U.toSI(25, "°C") - 298.15) < 1e-12);
  assert.ok(Math.abs(U.toSI(60, "deg") - Math.PI / 3) < 1e-15);
  assert.throws(() => U.parseUnit("furlong"));
});

test("pendulum: every guard passes and G2 agrees with the page's CORE", () => {
  const vals = valsOf(F.EXTRACTION), g = guardModel(F.EXTRACTION, F.MODEL, F.SCENE, F.HYPOTHESIS, vals);
  assert.ok(guardsPass(g), g.filter(x => !x.ok).map(x => x.id + ": " + x.detail).join("; "));
  assert.ok(g.every(x => x.ok), "G5–G7 pass too");
  const core = CORE.guards(F.EXTRACTION, CORE.MODEL, F.HYPOTHESIS, vals).find(x => x.id === "G2").rows;
  assert.deepEqual(g.find(x => x.id === "G2").rows.map(r => [r.id, r.ok]), core.map(r => [r.id, r.ok]));
});

test("pendulum: the general sweep finds the same limit as the exact solution", () => {
  const sys = E.compileModel(F.MODEL, F.EXTRACTION), sw = E.sweep(sys, F.MODEL, F.EXTRACTION, valsOf(F.EXTRACTION));
  let lo = 5, hi = 60; for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (CORE.exactPeriodRatio(mid * Math.PI / 180) - 1 > 0.01) hi = mid; else lo = mid; }
  assert.ok(Math.abs(sw.threshold - lo) < 1e-3, `${sw.threshold} vs ${lo}`);
  assert.ok(Math.abs(sw.points.at(-1).deviation.T - 0.073182) < 1e-5);
  assert.equal(sw.points[0].holds, true);
  assert.equal(sw.points.at(-1).holds, false);
});

test("guards catch a unit slip, an undefined symbol, a paraphrased quote and a bad scene", () => {
  const vals = valsOf(F.EXTRACTION);
  const m1 = clone(F.MODEL); m1.equations[1].rhs = "-(g/L)*sin(theta) - b*omega";
  assert.equal(guardModel(F.EXTRACTION, m1, F.SCENE, F.HYPOTHESIS, vals).find(x => x.id === "G2").ok, false);
  const m2 = clone(F.MODEL); m2.equations[1].rhs = "-(g/L)*sin(theta) - k*omega";
  assert.equal(guardModel(F.EXTRACTION, m2, F.SCENE, F.HYPOTHESIS, vals).find(x => x.id === "G1").ok, false);
  assert.equal(guardModel(F.EXTRACTION, F.MODEL, F.SCENE, F.HYPOTHESIS.replace("within 1%", "inside one percent"), vals).find(x => x.id === "G3").ok, false);
  const sc = clone(F.SCENE); sc.objects.find(o => o.id === "rod").to = ["theta", "-L"];
  assert.equal(guardModel(F.EXTRACTION, F.MODEL, sc, F.HYPOTHESIS, vals).find(x => x.id === "G7").ok, false);
  const sc2 = clone(F.SCENE); sc2.objects = sc2.objects.filter(o => o.id !== "bob");
  assert.match(guardModel(F.EXTRACTION, F.MODEL, sc2, F.HYPOTHESIS, vals).find(x => x.id === "G7").detail, /missing object “bob”/);
});

/* ---------- a second system: an RC circuit discharging ---------- */
test("RC circuit: units, measures, invariants and the claim all work without any pendulum code", () => {
  const ex = RC_EX, vals = valsOf(ex), scene = RC_SCENE;
  const g = guardModel(ex, RC_MODEL, scene, RC_TEXT, vals);
  assert.ok(g.every(x => x.ok), g.filter(x => !x.ok).map(x => x.id + ": " + x.detail).join("; "));
  const sys = E.compileModel(RC_MODEL, ex), sw = E.sweep(sys, RC_MODEL, ex, vals);
  for (const p of sw.points) {
    assert.ok(Math.abs(p.measured.Vf / 5 - Math.exp(-5)) < 1e-6, `Vf/V0 = ${p.measured.Vf / 5}`);
    assert.equal(p.holds, true);
  }
  assert.equal(sw.threshold, null);
  // a unit slip: V/R alone is a current, not a voltage rate
  const bad = clone(RC_MODEL); bad.equations[0].rhs = "-V/R";
  assert.match(guardModel(ex, bad, scene, RC_TEXT, vals).find(x => x.id === "G2").detail, /left side is/);
});
