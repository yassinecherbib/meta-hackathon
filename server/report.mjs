// Phases 4–6 and the evidence views, all plain code: the simulation, the validation sweep and its
// verdict, the revised hypotheses, the trace matrix, the run bundle and its seal.
import crypto from "node:crypto";
import { CORE } from "./core.mjs";
import * as S from "./store.mjs";
import * as E from "./engine.mjs";
import * as D from "./datasets.mjs";
import { guardModel, guardsPass } from "./guards.mjs";
import { fromSI } from "./units.mjs";

export const PHASES = [
  { id: "hypothesis", step: 1, title: "Hypothesis", by: "you" },
  { id: "extract", step: 2, title: "Variables & assumptions", by: "AI · JSON" },
  { id: "model", step: 3, title: "Equations & reasoning", by: "AI · CoT" },
  { id: "simulate", step: 4, title: "Simulation", by: "solver" },
  { id: "validate", step: 5, title: "Validation", by: "solver · data" },
  { id: "report", step: 6, title: "Verdict & report", by: "you" }
];
export const EVIDENCE = [
  { id: "trace", title: "Trace matrix" }, { id: "bundle", title: "Run bundle (JSON)" }, { id: "audit", title: "Audit trail" }, { id: "selftests", title: "Solver self-tests" }
];

export const guardsOf = h => h.model ? guardModel(S.extractionNow(h), S.modelNow(h), h.scene, h.text, S.valuesOf(h)) : [];

// where each hypothesis stands in the six phases (mirrors the page's rail and "Needs your attention")
export function status(h) {
  const g = guardsOf(h), ok = g.length && guardsPass(g);
  const done = { hypothesis: true, extract: !!h.approved, model: !!(h.model && ok), simulate: !!h.simulated, validate: !!h.validation, report: h.sealed.length > 0 };
  const now = PHASES.find(p => !done[p.id]);
  const attention = [];
  if (h.notTestable) attention.push({ phase: "hypothesis", text: `Not testable yet: ${h.notTestable.reason}`, questions: h.notTestable.questions });
  else if (!h.extraction) attention.push({ phase: "extract", text: "Run the extraction." });
  else if (!h.approved) attention.push({ phase: "extract", text: `Review ${h.extraction.assumptions.filter(a => a.kind === "implicit").length} implicit assumptions and approve.` });
  else if (!h.model) attention.push({ phase: "model", text: "Derive the equations." });
  else if (!ok) attention.push({ phase: "model", text: "A guard fails: fix the equation before simulating.", failing: g.filter(x => !x.ok && !x.skip).map(x => x.id) });
  else if (!h.bindings.length && !h.rejectedRefs.length) attention.push({ phase: "validate", text: "Cross-reference the model with trusted data." });
  else if (!h.validation) attention.push({ phase: "validate", text: "Run the validation sweep." });
  else attention.push({ phase: "report", text: `Verdict: ${h.validation.verdict}.` });
  if (h.extraction) h.extraction.assumptions.filter(a => a.critical).forEach(a => attention.push({ phase: "extract", text: `${a.id} is the assumption under test: ${a.text}` }));
  return { phases: PHASES.map(p => ({ ...p, done: done[p.id], current: now ? now.id === p.id : false })), guards: g.map(x => ({ id: x.id, ok: x.ok, skip: !!x.skip })), attention };
}

/* ---------- phase 4 · simulation ---------- */
function evalScene(scene, env) {
  const ev = src => { try { return CORE.evaluate(String(src), env); } catch { return NaN; } };
  return scene.objects.map(o => {
    const f = { id: o.id, shape: o.shape };
    for (const [k, v] of Object.entries(o)) {
      if (["id", "shape", "style", "label", "text"].includes(k)) continue;
      if (Array.isArray(v)) f[k] = v.map(ev);
      else if (typeof v === "string") f[k] = ev(v);
      else if (k === "scale") f[k] = v;
    }
    return f;
  });
}
export function simulate(h, overrides = {}) {
  const ex = S.extractionNow(h), m = S.modelNow(h), vals = Object.assign(S.valuesOf(h), overrides);
  const g = guardModel(ex, m, h.scene, h.text, vals);
  if (!guardsPass(g)) throw new Error("Simulation blocked: a guard fails (" + g.filter(x => !x.ok && !x.skip).map(x => x.id).join(", ") + ")");
  const sys = E.compileModel(m, ex), tr = E.trajectory(sys, m, ex, vals);
  // the scene, evaluated by code at up to 300 frames, so any client can draw it without the solver
  let frames = null;
  if (h.scene) {
    const envP = E.withParams(sys, E.envOf(ex, vals)), k = Math.max(1, Math.ceil(tr.t.length / 300));
    frames = { frame: { width: CORE.evaluate(String(h.scene.frame.width), envP), center: h.scene.frame.center.map(s => CORE.evaluate(String(s), envP)) }, t: [], objects: [] };
    for (let i = 0; i < tr.t.length; i += k) {
      const env = Object.assign({}, envP, { t: tr.t[i] });
      for (const s in tr.state) env[s] = tr.state[s][i];
      for (const s in tr.observables) env[s] = tr.observables[s][i];
      frames.t.push(tr.t[i]); frames.objects.push(evalScene(h.scene, env));
    }
  }
  return { values: vals, ...tr, scene: frames };
}

/* ---------- phase 5 · validation ---------- */
const margin = c => !c ? 0 : (["≥", ">=", ">"].includes(c.op) ? c.rhs - c.lhs : c.lhs - c.rhs);
export function validate(h, sweepOverride) {
  const ex = S.extractionNow(h), m0 = S.modelNow(h), vals = Object.assign(S.valuesOf(h), (h.revision && h.revision.values) || {});
  const g = guardModel(ex, m0, h.scene, h.text, vals);
  if (!guardsPass(g)) throw new Error("Validation blocked: a guard fails");
  const cfg = Object.assign({}, m0.sweep, (h.revision && h.revision.sweep) || {}, sweepOverride || {});
  const m = Object.assign({}, m0, { sweep: cfg }), sys = E.compileModel(m, ex);
  const sw = E.sweep(sys, m, ex, vals, cfg);
  const refs = [];
  for (const b of h.bindings) {
    if (h.refDecisions[b.reference] === "rejected") continue;
    const g8 = D.checkBinding(b, ex, m);
    refs.push(g8.ok ? Object.assign(D.compare(b, sys, m, ex, vals), { g8 }) : { reference: b.reference, g8, pass: false, counts: g8.counts, note: "G8 fails for the current model" });
  }
  const counting = refs.filter(r => r.counts && r.g8.ok), modelOk = counting.length > 0 && counting.every(r => r.pass);
  const holds = sw.points.every(p => p.holds), worst = sw.points.reduce((w, p) => margin(p.claim) > margin(w.claim) ? p : w, sw.points[0]);
  const reason = !counting.length ? "no trusted reference validates the model (curated, verified analytic or your own data)" : !modelOk ? "the model disagrees with a trusted reference" : "";
  const verdict = reason ? "inconclusive" : holds ? "supported" : "rejected";
  const V = E.varMap(ex), sv = V[cfg.variable];
  const v = {
    verdict, reason, holds, threshold: sw.threshold, note: sw.note, sweep: sw.config, unit: sv.unit,
    worst: { x: worst.x, measured: worst.display, deviation: worst.deviation, claim: worst.claim },
    points: sw.points.map(p => ({ x: p.x, measured: p.display, predicted: Object.fromEntries(Object.entries(p.predicted).map(([k, x]) => [k, V[k] ? fromSI(x, V[k].unit) : x])), deviation: p.deviation, holds: p.holds, lhs: p.claim && p.claim.lhs, rhs: p.claim && p.claim.rhs })),
    references: refs, guards: g.map(x => ({ id: x.id, ok: x.ok, skip: !!x.skip, detail: x.detail })), revision: h.revision || null, ms: sw.ms
  };
  v.revisions = revisions(h, ex, m, v);
  return v;
}
// revised hypotheses computed from the sweep, never written by the AI
function revisions(h, ex, m, v) {
  if (v.verdict !== "rejected") return [];
  const out = [], V = E.varMap(ex), sv = V[m.sweep.variable], claimEq = m.equations.find(e => e.kind === "claim");
  if (v.threshold != null) {
    const to = +(Math.floor(v.threshold * 100) / 100).toPrecision(6);
    out.push({ kind: "domain", sweep: { to }, text: `The claim holds for ${m.sweep.variable} from ${m.sweep.from} up to ${to} ${sv.unit}.`, why: `The solver finds the limit at ${v.threshold.toPrecision(6)} ${sv.unit}.` });
  }
  if (claimEq && /^[A-Za-z_]\w*$/.test(claimEq.rhs) && V[claimEq.rhs] && ["≤", "<=", "<"].includes(claimEq.op || "≤")) {
    const tolSym = claimEq.rhs, need = Math.max(...v.points.map(p => p.lhs)), shown = fromSI(need, V[tolSym].unit), rounded = +(Math.ceil(shown * 1.0001 * 100) / 100).toPrecision(4);
    out.push({ kind: "tolerance", values: { [tolSym]: rounded }, text: `The claim holds on the whole domain with ${tolSym} = ${rounded} ${V[tolSym].unit}.`, why: `The largest |deviation| on the swept domain is ${shown.toPrecision(4)} ${V[tolSym].unit}.` });
  }
  return out;
}

/* ---------- evidence ---------- */
export function traceMatrix(h) {
  const ex = S.extractionNow(h), m = S.modelNow(h); if (!ex || !m) return null;
  const syms = e => { const s = new Set(); try { CORE.symbols(CORE.parse(e.rhs), s); if (e.lhs) CORE.symbols(CORE.parse(e.lhs), s); } catch { /* reported by G1 */ } if (e.state) s.add(e.state); return s; };
  const eqSyms = m.equations.map(e => [e.id, syms(e)]);
  const sceneSyms = (h.scene ? h.scene.objects : []).map(o => { const s = new Set(); Object.values(o).forEach(v => [].concat(v).forEach(x => { if (typeof x === "string") { try { CORE.symbols(CORE.parse(x), s); } catch { /* text field */ } } })); return [o.id, s]; });
  const rows = ex.variables.map(v => ({
    symbol: v.symbol, name: v.name, unit: v.unit, role: v.role,
    equations: eqSyms.filter(([, s]) => s.has(v.symbol)).map(([id]) => id),
    objects: [...new Set([...(v.objects || []), ...sceneSyms.filter(([, s]) => s.has(v.symbol)).map(([id]) => id)])],
    assumptions: ex.assumptions.filter(a => (a.vars || []).includes(v.symbol)).map(a => a.id),
    references: h.bindings.filter(b => [b.x, b.y, ...(b.inputs || []), ...(b.conditions || [])].some(p => p && p.symbol === v.symbol)).map(b => b.reference)
  }));
  return { equations: m.equations.map(e => e.id), rows, unused: rows.filter(r => !r.equations.length).map(r => r.symbol) };
}
export function bundle(h) {
  return {
    schema: "prelab.run/0.2", id: h.id, created: h.created, hypothesis: h.text,
    extraction: S.extractionNow(h), reasoning: h.reasoning, model: S.modelNow(h), scene: h.scene,
    guards: guardsOf(h).map(g => ({ id: g.id, name: g.name, ok: g.ok, skip: !!g.skip, detail: g.detail })),
    references: h.bindings.map(b => ({ reference: b.reference, x: b.x, y: b.y, inputs: b.inputs, conditions: b.conditions, unmodelled: b.unmodelled, why: b.why, caveats: b.caveats, decision: h.refDecisions[b.reference] || "accepted" })),
    rejected_references: h.rejectedRefs,
    validation: h.validation ? { verdict: h.validation.verdict, reason: h.validation.reason, threshold: h.validation.threshold, sweep: h.validation.sweep, worst: h.validation.worst, references: h.validation.references.map(r => ({ reference: r.reference, trust: r.trust, counts: r.counts, pass: r.pass, rule: r.rule, chi2N: r.chi2N, maxRelErr: r.maxRelErr, n: r.n })), revision: h.validation.revision } : null,
    datasets: h.bindings.map(b => { const d = D.byId(b.reference); return d ? { id: d.id, trust: d.trust, sha256: d.sha256 || null, provenance: d.provenance } : { id: b.reference, missing: true }; })
  };
}
export const sealOf = b => crypto.createHash("sha256").update(JSON.stringify(b)).digest("hex");
