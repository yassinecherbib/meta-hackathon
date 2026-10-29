// The deterministic guards, generalised. G1–G6 follow the page's guards (same ids, same meaning) but run
// over any model; G7 checks the 2D scene. G8 (dataset bindings) lives in datasets.mjs.
// A guard never asks the language model anything: it is plain code over the JSON.
import { CORE } from "./core.mjs";
import { parseUnit, knownUnit, dims, dimEq, dimStr, DIMLESS } from "./units.mjs";
import * as E from "./engine.mjs";

const norm = s => String(s).replace(/\s+/g, " ").trim();
const LENGTH = [0, 1, 0, 0, 0, 0, 0];
const addD = (a, b, s = 1) => a.map((x, i) => x + s * b[i]);

export function dimOfFactory(ex) {
  const V = E.varMap(ex);
  return s => s === "t" ? [0, 0, 1, 0, 0, 0, 0] : V[s] && knownUnit(V[s].unit) ? parseUnit(V[s].unit).d : null;
}
const parsed = src => { try { return { ast: CORE.parse(String(src)) }; } catch (e) { return { error: e.message }; } };

export function guardModel(ex, model, scene, hypText, vals) {
  const V = E.varMap(ex), out = [], dimOf = dimOfFactory(ex);
  const defined = s => s === "t" || !!V[s];
  let sys = null;
  try { sys = E.compileModel(model, ex); } catch (e) { /* reported by G1 */ }

  // G1 · every symbol is defined
  const undef = [], exprs = [];
  for (const e of model.equations || []) {
    for (const f of ["rhs", "lhs"]) if (e[f] != null) exprs.push([e.id, e[f]]);
    if (e.state && !defined(e.state)) undef.push(`${e.id}: “${e.state}”`);
  }
  for (const [k, m] of Object.entries(model.measure || {})) { if (!defined(k)) undef.push(`measure “${k}”`); if (!defined(m.of)) undef.push(`measure ${k}.of “${m.of}”`); }
  for (const [k, src] of Object.entries(model.prediction || {})) { if (!defined(k)) undef.push(`prediction “${k}”`); exprs.push([`prediction ${k}`, src]); }
  (model.invariants || []).forEach((iv, i) => exprs.push([`invariant ${i + 1}`, iv.expr]));
  if (model.sweep && !defined(model.sweep.variable)) undef.push(`sweep variable “${model.sweep.variable}”`);
  for (const [where, src] of exprs) { const p = parsed(src); if (p.error) undef.push(`${where}: ${p.error}`); else CORE.symbols(p.ast).forEach(s => { if (!defined(s)) undef.push(`${where}: “${s}”`); }); }
  out.push({ id: "G1", name: "Every symbol is defined", how: "Each symbol in each equation, measure, prediction and invariant must be a variable in the extraction, with a unit and a definition.", ok: !undef.length, detail: undef.length ? "Undefined: " + undef.join(", ") : `${ex.variables.length} variables, ${(model.equations || []).length} equations, all symbols defined` });

  // G2 · units are consistent (seven SI dimensions)
  const rows = [], unitErr = [];
  ex.variables.forEach(v => { if (!knownUnit(v.unit)) unitErr.push(`${v.symbol}: unknown unit “${v.unit}”`); });
  for (const e of model.equations || []) {
    const errs = [], r = parsed(e.rhs);
    if (r.error) { rows.push({ id: e.id, lhs: "?", rhs: "?", ok: false, errs: [r.error] }); unitErr.push(`${e.id}: ${r.error}`); continue; }
    const rd = dims(r.ast, dimOf, errs);
    let ld = null;
    if (e.kind === "ode") ld = dimOf(e.state) && addD(dimOf(e.state), [0, 0, 1, 0, 0, 0, 0], -1);
    else if (e.kind === "ic") ld = dimOf(e.state);
    else if (e.lhs != null) { const l = parsed(e.lhs); ld = l.ast ? dims(l.ast, dimOf, errs) : null; if (l.error) errs.push(l.error); }
    if (ld && rd && !dimEq(ld, rd) && !(e.kind === "ic" && String(e.rhs).trim() === "0")) errs.push(`left side is ${dimStr(ld)}, right side is ${dimStr(rd)}`);
    rows.push({ id: e.id, lhs: dimStr(ld), rhs: dimStr(rd), ok: !errs.length, errs });
    errs.forEach(x => unitErr.push(`${e.id}: ${x}`));
  }
  for (const [k, src] of Object.entries(model.prediction || {})) {
    const errs = [], p = parsed(src); if (!p.ast) continue;
    const d = dims(p.ast, dimOf, errs);
    if (d && dimOf(k) && !dimEq(d, dimOf(k))) errs.push(`prediction for ${k} is ${dimStr(d)}, ${k} is ${dimStr(dimOf(k))}`);
    errs.forEach(x => unitErr.push(`prediction ${k}: ${x}`));
  }
  out.push({ id: "G2", name: "Units are consistent", how: "Dimensional analysis over every equation and prediction: both sides match, added terms match, functions take dimensionless arguments. Seven SI base dimensions.", ok: !unitErr.length, detail: unitErr.length ? unitErr.join("; ") : `${rows.length} equations dimensionally consistent`, rows });

  // G3 · every quote is verbatim in the hypothesis
  const quotes = [];
  ex.variables.forEach(v => v.source && v.source.quote && quotes.push([v.symbol, v.source.quote]));
  (ex.assumptions || []).forEach(a => a.quote && quotes.push([a.id, a.quote]));
  if (ex.claim && ex.claim.quote) quotes.push(["claim", ex.claim.quote]);
  const bad = quotes.filter(([, q]) => !norm(hypText).includes(norm(q)));
  out.push({ id: "G3", name: "Every quote is verbatim", how: "Each “source” quote must appear word for word in the hypothesis, so nothing is invented.", ok: !bad.length, detail: bad.length ? "Not in the hypothesis: " + bad.map(([k, q]) => `${k} “${q}”`).join(", ") : `${quotes.length} quotes found word for word` });

  // G4 · values are in their physical range
  const range = ex.variables.filter(v => v.range).filter(v => { const x = vals[v.symbol] != null ? vals[v.symbol] : v.value; return !(x >= v.range[0] && x <= v.range[1]); });
  out.push({ id: "G4", name: "Values are physical", how: "Each value must lie in the range declared with it.", ok: !range.length, detail: range.length ? range.map(v => `${v.symbol} outside [${v.range.join(", ")}] ${v.unit}`).join("; ") : `${ex.variables.filter(v => v.range).length} values inside their ranges` });

  // G5 · convergence and G6 · invariants run the solver, so only on a well-formed model
  const sv = model.solver || {}, at = model.sweep ? model.sweep.to : null;
  const g5 = { id: "G5", name: "The solver has converged", how: `Every measured quantity at ${model.sweep ? model.sweep.variable + " = " + at : "the sweep end"} computed with dt and dt/2; the difference must be below 10⁻⁶ (relative).`, ok: false, detail: "" };
  const g6 = { id: "G6", name: "Invariants hold", how: "Every conserved quantity the model declares must stay constant to its tolerance over the whole run.", ok: false, detail: "" };
  if (sys && out[0].ok && out[1].ok && out[3].ok && model.sweep) {
    try {
      const a = E.point(sys, model, ex, vals, at, sv.dt), b = E.point(sys, model, ex, vals, at, sv.dt / 2);
      const diffs = Object.keys(b.measured).map(k => [k, Math.abs(a.measured[k] - b.measured[k]) / Math.abs(b.measured[k])]);
      g5.ok = diffs.length > 0 && diffs.every(([, d]) => d < 1e-6);
      g5.detail = diffs.length ? diffs.map(([k, d]) => `${k}: Δ = ${Number.isFinite(d) ? d.toExponential(1) : "not measurable"}`).join(", ") : "nothing to measure";
    } catch (e) { g5.detail = e.message; }
    const inv = model.invariants || [];
    if (!inv.length) { g6.skip = true; g6.ok = true; g6.detail = "The model declares no invariant"; }
    else try {
      const env = E.envOf(ex, Object.assign({}, vals, { [model.sweep.variable]: at })), envP = E.withParams(sys, env);
      const r = CORE.simulate(sys, env, { dt: sv.dt, duration: E.durationOf(model, envP), every: 10 });
      const res = inv.map(iv => {
        const f = CORE.compile(CORE.parse(iv.expr)); let v0 = null, drift = 0;
        for (let i = 0; i < r.t.length; i++) {
          const e = Object.assign({}, envP, { t: r.t[i] });
          sys.state.forEach((s, j) => { e[s] = r.y[j][i]; });
          for (const k in r.obs) e[k] = r.obs[k][i];
          const v = f(e); if (v0 === null) v0 = v; drift = Math.max(drift, Math.abs(v - v0));
        }
        const rel = drift / Math.max(Math.abs(v0), 1e-300);
        return { expr: iv.expr, rel, ok: rel < (iv.tol || 1e-6) };
      });
      g6.ok = res.every(x => x.ok); g6.detail = res.map(x => `${x.expr}: max drift ${x.rel.toExponential(1)}`).join("; ");
    } catch (e) { g6.detail = e.message; }
  } else { g5.skip = g6.skip = true; g5.detail = g6.detail = "Skipped until G1, G2 and G4 pass"; }
  out.push(g5, g6);

  // G7 · the scene is drawable and traceable
  out.push(guardScene(ex, scene, dimOf));
  return out;
}
export const guardsPass = g => g.length && g.every(x => x.ok || x.skip) && g.slice(0, 4).every(x => x.ok);

/* ---------- G7: prelab.scene/0.1 ---------- */
// Expected dimension of each expression field, per shape. Pairs ([x, y]) are coordinates.
const SHAPES = {
  point: { at: "pair:L" }, line: { from: "pair:L", to: "pair:L" }, circle: { at: "pair:L", r: "L" },
  rect: { at: "pair:L", size: "pair:L" }, arrow: { at: "pair:L", vec: "pair:vec" }, angle: { center: "pair:L", from: "1", to: "1" },
  spring: { from: "pair:L", to: "pair:L" }, trace: { at: "pair:L" }, label: { at: "pair:L" },
  gauge: { value: "any", min: "same", max: "same" }, bar: { value: "any", min: "same", max: "same" }, fill: { value: "1" }, heat: { value: "any", min: "same", max: "same" }
};
const isZero = ast => ast.k === "num" && ast.v === 0 || (ast.k === "neg" || ast.k === "par") && isZero(ast.a);
export function guardScene(ex, scene, dimOf = dimOfFactory(ex)) {
  const g = { id: "G7", name: "The scene is drawable and traceable", how: "Every scene object has a known shape and parseable expressions over defined symbols; coordinates are lengths; every object a variable points to exists.", ok: false, detail: "" };
  if (!scene) { g.skip = true; g.ok = true; g.detail = "No scene yet"; return g; }
  const errs = [], ids = new Set();
  if (!Array.isArray(scene.objects)) errs.push("scene.objects must be a list");
  for (const [field, src] of [["frame.width", scene.frame && scene.frame.width], ...((scene.frame && scene.frame.center) || []).map(s => ["frame.center", s])]) {
    if (src == null) { errs.push(`${field} is required`); continue; }
    const p = parsed(src), e = []; const d = p.ast && !isZero(p.ast) && dims(p.ast, dimOf, e);
    if (p.error) errs.push(`${field}: ${p.error}`); else if (d && !dimEq(d, LENGTH)) errs.push(`${field} must be a length, got ${dimStr(d)}`); e.forEach(x => errs.push(`${field}: ${x}`));
  }
  for (const o of scene.objects || []) {
    if (!o.id || ids.has(o.id)) errs.push(`object id “${o.id}” missing or repeated`); ids.add(o.id);
    const spec = SHAPES[o.shape]; if (!spec) { errs.push(`${o.id}: unknown shape “${o.shape}”`); continue; }
    let valueDim = null;
    for (const [field, want] of Object.entries(spec)) {
      if (o[field] == null) { if (!["min", "max"].includes(field)) errs.push(`${o.id}: missing “${field}”`); continue; }
      const parts = want.startsWith("pair:") ? (Array.isArray(o[field]) && o[field].length === 2 ? o[field] : (errs.push(`${o.id}.${field} must be [x, y]`), [])) : [o[field]];
      for (const src of parts) {
        const p = parsed(src); if (p.error) { errs.push(`${o.id}.${field}: ${p.error}`); continue; }
        if (isZero(p.ast)) continue; // a literal 0 has every dimension
        const e = [], d = dims(p.ast, dimOf, e); e.forEach(x => errs.push(`${o.id}.${field}: ${x}`)); if (!d) continue;
        const need = want.replace("pair:", "");
        if (need === "L" && !dimEq(d, LENGTH)) errs.push(`${o.id}.${field} must be a length, got ${dimStr(d)}`);
        if (need === "1" && !dimEq(d, DIMLESS)) errs.push(`${o.id}.${field} must be dimensionless, got ${dimStr(d)}`);
        if (need === "vec") {
          // an arrow draws any vector (velocity, force, …) scaled to a length: dim(vec) · dim(scale.unit) = length
          let sc = [0, 0, 0, 0, 0, 0, 0];
          if (o.scale) { if (!knownUnit(o.scale.unit) || !(o.scale.value > 0)) { errs.push(`${o.id}.scale needs a positive value and a known unit`); continue; } sc = parseUnit(o.scale.unit).d; }
          if (!dimEq(addD(d, sc), LENGTH)) errs.push(`${o.id}.vec is ${dimStr(d)}; with scale ${o.scale ? o.scale.unit : "(none)"} it must become a length`);
        }
        if (need === "any") valueDim = d;
        if (need === "same" && valueDim && !dimEq(d, valueDim)) errs.push(`${o.id}.${field} must have the dimension of value (${dimStr(valueDim)})`);
      }
    }
  }
  ex.variables.forEach(v => (v.objects || []).forEach(id => { if (!ids.has(id)) errs.push(`variable ${v.symbol} points to missing object “${id}”`); }));
  g.ok = !errs.length; g.detail = errs.length ? errs.join("; ") : `${ids.size} objects, all drawable and traced`;
  return g;
}
