// The general engine: everything the page hard-wires to the pendulum, driven by the model JSON instead.
// It reuses CORE's compiler and RK4 solver; what is new here is
//   model.measure     period | final | max | min | value_at | first_crossing | steady_state
//   model.prediction  the formula under test, per measured quantity
//   model.invariants  conserved expressions for the energy-style check (G6)
//   model.sweep       which variable to sweep, over what range
// Units come from units.mjs (seven SI dimensions, affine °C), not CORE's three.
import { CORE } from "./core.mjs";
import { parseUnit, fromSI } from "./units.mjs";

export const varMap = ex => Object.fromEntries(ex.variables.map(v => [v.symbol, v]));

// SI values for every variable that has one: the scientist's value × unit factor + offset
export function envOf(ex, vals) {
  const env = {};
  for (const v of ex.variables) {
    const x = vals[v.symbol] != null ? vals[v.symbol] : v.value;
    if (x == null) continue;
    const u = parseUnit(v.unit);
    env[v.symbol] = x * u.f + u.o;
  }
  return env;
}
export const compileModel = (model, ex) => CORE.compileModel(model, ex);
export function withParams(sys, env) { const e = Object.assign({}, env); sys.params.forEach(p => { e[p.sym] = p.f(e); }); return e; }
export function durationOf(model, envP) {
  const d = (model.solver || {}).duration;
  const x = typeof d === "number" ? d : CORE.evaluate(String(d), envP);
  if (!(x > 0) || !Number.isFinite(x)) throw new Error(`solver.duration must be a positive number, got ${x}`);
  return x;
}

/* ---------- measurement ---------- */
function seriesOf(sys, r, sym) {
  if (sym === "t") return r.t;
  const i = sys.state.indexOf(sym);
  if (i >= 0) return r.y[i];
  if (r.obs[sym]) return r.obs[sym];
  throw new Error(`“${sym}” is neither a state variable nor an observable`);
}
const lerpCross = (t0, t1, y0, y1, level) => t0 + (level - y0) / (y1 - y0) * (t1 - t0);
function measureOne(spec, sys, r, envP) {
  const ys = seriesOf(sys, r, spec.of), ts = r.t;
  switch (spec.method) {
    case "final": return ys[ys.length - 1];
    case "steady_state": return ys[ys.length - 1];
    case "max": return Math.max(...ys);
    case "min": return Math.min(...ys);
    case "value_at": {
      const at = typeof spec.t === "number" ? spec.t : CORE.evaluate(String(spec.t), envP);
      for (let i = 1; i < ts.length; i++) if (ts[i] >= at) return ys[i - 1] + (ys[i] - ys[i - 1]) * (at - ts[i - 1]) / (ts[i] - ts[i - 1]);
      return NaN;
    }
    case "first_crossing": {
      const level = typeof spec.level === "number" ? spec.level : CORE.evaluate(String(spec.level), envP), dir = spec.direction || "any";
      for (let i = 1; i < ys.length; i++) {
        const up = ys[i - 1] < level && ys[i] >= level, down = ys[i - 1] > level && ys[i] <= level;
        if ((dir !== "down" && up) || (dir !== "up" && down)) return lerpCross(ts[i - 1], ts[i], ys[i - 1], ys[i], level);
      }
      return NaN;
    }
    case "period": {
      // from upward zero crossings found by the solver (Hermite, state variables) or by the samples
      if (r.crossOf === spec.of && r.crossings.length >= 2) return r.crossings[1] - r.crossings[0];
      const c = [];
      for (let i = 1; i < ys.length && c.length < 2; i++) if (ys[i - 1] < 0 && ys[i] >= 0) c.push(lerpCross(ts[i - 1], ts[i], ys[i - 1], ys[i], 0));
      return c.length >= 2 ? c[1] - c[0] : NaN;
    }
  }
  throw new Error(`Unknown measure method “${spec.method}”`);
}
// Runs the model once for the given SI environment and measures every quantity in model.measure.
export function measure(sys, model, env, dt) {
  const envP = withParams(sys, env), specs = Object.entries(model.measure || {});
  const periods = specs.filter(([, m]) => m.method === "period" && sys.state.includes(m.of));
  const out = {};
  let steps = 0;
  if (specs.length && periods.length === specs.length) {
    // only periods: stop as soon as two crossings are found
    for (const [sym, m] of specs) {
      const r = CORE.simulate(sys, env, { dt, duration: durationOf(model, envP), every: 1e9, measure: m.of, stopAfter: 2 });
      out[sym] = r.period; steps += r.steps;
    }
  } else if (specs.length) {
    const crossOf = periods.length ? periods[0][1].of : undefined;
    const r = CORE.simulate(sys, env, { dt, duration: durationOf(model, envP), every: 1, measure: crossOf });
    r.crossOf = crossOf; steps = r.steps;
    for (const [sym, m] of specs) out[sym] = measureOne(m, sys, r, envP);
  }
  return { values: out, envP, steps };
}

/* ---------- claim and prediction ---------- */
const OPS = { "≤": (a, b) => a <= b, "<=": (a, b) => a <= b, "<": (a, b) => a < b, "≥": (a, b) => a >= b, ">=": (a, b) => a >= b, ">": (a, b) => a > b, "=": (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)) };
export function claimCheck(sys, envP, measured) {
  const c = sys.claim; if (!c) return null;
  const e = Object.assign({}, envP, measured);
  const lhs = CORE.compile(c.lhsAst)(e), rhs = CORE.compile(c.rhsAst)(e), op = OPS[c.op || "≤"];
  if (!op) throw new Error(`Unknown claim operator “${c.op}”`);
  return { lhs, rhs, op: c.op || "≤", holds: Number.isFinite(lhs) && Number.isFinite(rhs) && op(lhs, rhs) };
}
export function predict(model, envP) {
  const out = {};
  for (const [sym, src] of Object.entries(model.prediction || {})) out[sym] = CORE.evaluate(String(src), envP);
  return out;
}

/* ---------- one point, a sweep, the threshold ---------- */
export function point(sys, model, ex, vals, x, dt, overrides = {}) {
  const sv = model.sweep.variable, V = varMap(ex);
  const env = envOf(ex, Object.assign({}, vals, overrides, { [sv]: x }));
  const m = measure(sys, model, env, dt), pred = predict(model, m.envP), claim = claimCheck(sys, m.envP, m.values);
  const display = Object.fromEntries(Object.entries(m.values).map(([k, v]) => [k, V[k] ? fromSI(v, V[k].unit) : v]));
  const deviation = Object.fromEntries(Object.keys(pred).filter(k => k in m.values).map(k => [k, m.values[k] / pred[k] - 1]));
  return { x, measured: m.values, display, predicted: pred, deviation, claim, holds: claim ? claim.holds : null, steps: m.steps };
}
export function sweep(sys, model, ex, vals, cfg = model.sweep) {
  const dt = model.solver.dt, pts = [], t0 = performance.now();
  if (!(cfg.step > 0) || cfg.to < cfg.from) throw new Error("sweep needs from ≤ to and step > 0");
  if ((cfg.to - cfg.from) / cfg.step > 2000) throw new Error("sweep has more than 2000 points");
  for (let x = cfg.from; x <= cfg.to + 1e-9 * Math.max(1, Math.abs(cfg.to)); x += cfg.step) pts.push(point(sys, model, ex, vals, +x.toPrecision(12), dt));
  const i = pts.findIndex(p => p.holds === false);
  let threshold = null, note = "";
  if (i > 0) threshold = bisect(sys, model, ex, vals, pts[i - 1].x, pts[i].x, dt);
  else if (i === 0) note = `fails at the first point (${cfg.from})`;
  else note = "holds at every swept point";
  return { config: { variable: model.sweep.variable, from: cfg.from, to: cfg.to, step: cfg.step }, points: pts, threshold, note, ms: performance.now() - t0 };
}
// where the claim flips, by bisection on the solver between a passing and a failing point
export function bisect(sys, model, ex, vals, lo, hi, dt, iterations = 30) {
  const fails = x => point(sys, model, ex, vals, x, dt).holds === false;
  for (let k = 0; k < iterations; k++) { const mid = (lo + hi) / 2; if (fails(mid)) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

/* ---------- a trajectory for phase 4 (simulation screen) ---------- */
export function trajectory(sys, model, ex, vals, maxPoints = 1500) {
  const env = envOf(ex, vals), envP = withParams(sys, env), sv = model.solver;
  const t0 = performance.now();
  const r = CORE.simulate(sys, env, { dt: sv.dt, duration: durationOf(model, envP), every: sv.sample_every || 10 });
  const k = Math.max(1, Math.ceil(r.t.length / maxPoints)), thin = a => a.filter((_, i) => i % k === 0);
  const m = measure(sys, model, env, sv.dt);
  return {
    t: thin(r.t), state: Object.fromEntries(sys.state.map((s, i) => [s, thin(r.y[i])])), observables: Object.fromEntries(Object.entries(r.obs).map(([s, a]) => [s, thin(a)])),
    measured: m.values, predicted: predict(model, m.envP), claim: claimCheck(sys, m.envP, m.values), params: Object.fromEntries(sys.params.map(p => [p.sym, m.envP[p.sym]])),
    steps: r.steps, diverged: !!r.diverged, ms: performance.now() - t0
  };
}
