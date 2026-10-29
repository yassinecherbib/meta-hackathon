// The AI stages, one per pipeline phase that needs the language model:
//   extract     phase 2 · Variables & assumptions
//   model       phase 3 · Equations & reasoning
//   references  phase 5 · Validation (cross-referencing; the comparison itself is code)
//   chat        phase 3 · "Ask about this model"
// Each runs as a run (runs.mjs) and ends by storing its result on the hypothesis.
import * as P from "./prompts.mjs";
import * as S from "./store.mjs";
import * as E from "./engine.mjs";
import * as D from "./datasets.mjs";
import { guardModel, guardsPass } from "./guards.mjs";
import { knownUnit } from "./units.mjs";
import { createLLM } from "./llm.mjs";
import { runAgent } from "./agent.mjs";
import { emit, finish } from "./runs.mjs";

const norm = s => String(s).replace(/\s+/g, " ").trim();
const report = g => g.map(x => ({ id: x.id, name: x.name, ok: x.ok, skip: !!x.skip, detail: x.detail }));

/* ---------- phase 2 · extract ---------- */
export function checkExtraction(ex, text) {
  const errs = [];
  if (!ex || typeof ex !== "object") return ["extraction must be an object"];
  if (ex.schema !== "prelab.extraction/0.1") errs.push("schema must be prelab.extraction/0.1");
  if (!Array.isArray(ex.variables) || !ex.variables.length) errs.push("variables must be a non-empty list");
  if (!Array.isArray(ex.assumptions)) errs.push("assumptions must be a list");
  if (errs.length) return errs;
  const syms = new Set();
  for (const v of ex.variables) {
    if (!/^[A-Za-z_]\w*$/.test(v.symbol || "")) errs.push(`symbol “${v.symbol}” must be an identifier`);
    if (syms.has(v.symbol)) errs.push(`symbol ${v.symbol} is declared twice`); syms.add(v.symbol);
    if (!knownUnit(v.unit)) errs.push(`${v.symbol}: unknown unit “${v.unit}”`);
    if (!v.definition) errs.push(`${v.symbol}: definition missing`);
    if (!v.source || !v.source.kind) errs.push(`${v.symbol}: source missing`);
    if (["parameter", "constant", "swept"].includes(v.role) && !(Number.isFinite(v.value) && Array.isArray(v.range))) errs.push(`${v.symbol}: a ${v.role} needs a value and a range`);
    if (v.range && Number.isFinite(v.value) && !(v.value >= v.range[0] && v.value <= v.range[1])) errs.push(`${v.symbol} = ${v.value} is outside its range ${JSON.stringify(v.range)} (G4)`);
  }
  const c = ex.claim || {};
  if (!syms.has(c.quantity)) errs.push("claim.quantity must be a declared symbol");
  if (c.tolerance && !syms.has(c.tolerance)) errs.push("claim.tolerance must be a declared symbol");
  if (!c.domain || !syms.has(c.domain.variable)) errs.push("claim.domain.variable must be a declared symbol");
  const quotes = [...ex.variables.filter(v => v.source && v.source.quote).map(v => [v.symbol, v.source.quote]), ...ex.assumptions.filter(a => a.quote).map(a => [a.id, a.quote]), ...(c.quote ? [["claim", c.quote]] : [])];
  quotes.forEach(([k, q]) => { if (!norm(text).includes(norm(q))) errs.push(`${k}: quote “${q}” is not word for word in the hypothesis (G3)`); });
  return errs;
}
async function extract(h, run, llm) {
  const messages = [{ role: "system", content: P.EXTRACT }, { role: "user", content: `Hypothesis:\n${h.text}` }];
  let notTestable = null;
  const out = await runAgent({ llm, messages, signal: run.abort.signal, emit: (t, d) => emit(run, t, d), tools: {
    submit_extraction: { final: true, description: "Submit the extraction JSON (prelab.extraction/0.1).", parameters: { type: "object", properties: { extraction: { type: "object" } }, required: ["extraction"] },
      handler: ({ extraction }) => { const errs = checkExtraction(extraction, h.text); if (!errs.length) emit(run, "json", { extraction }); return errs.length ? { ok: false, errors: errs } : { ok: true, value: extraction, summary: `${extraction.variables.length} variables, ${extraction.assumptions.length} assumptions` }; } },
    not_testable: { final: true, description: "The hypothesis cannot be simulated yet: list the questions for the scientist.", parameters: { type: "object", properties: { reason: { type: "string" }, questions: { type: "array", items: { type: "string" } } }, required: ["reason", "questions"] },
      handler: a => { notTestable = a; return { ok: true, value: null, summary: a.reason }; } }
  } });
  if (notTestable) { h.notTestable = notTestable; S.audit("ai", h.id, "Hypothesis not testable yet", notTestable.reason); return { notTestable }; }
  const ex = out.value;
  ex.hypothesis_id = h.id;
  Object.assign(h, { extraction: ex, edits: {}, approved: false, notTestable: null, reasoning: null, model: null, scene: null, eqEdits: {}, bindings: [], rejectedRefs: [], sweep: null, validation: null });
  S.audit("ai", h.id, "Extracted variables and assumptions", `${ex.variables.length} variables, ${ex.assumptions.length} assumptions, ${out.repairs} repairs`);
  return { variables: ex.variables.length, assumptions: ex.assumptions.length, repairs: out.repairs };
}

/* ---------- phase 3 · model ---------- */
async function model(h, run, llm) {
  const ex = S.extractionNow(h), vals = S.valuesOf(h), steps = [];
  const critical = ex.assumptions.filter(a => a.critical).map(a => a.id);
  const guarded = (m, sc) => guardModel(ex, m, sc, h.text, vals);
  const messages = [{ role: "system", content: P.MODEL }, { role: "user", content: `Hypothesis:\n${h.text}\n\nApproved extraction (with the scientist's edits):\n${JSON.stringify(ex, null, 2)}` }];
  const obj = { type: "object" };
  const out = await runAgent({ llm, messages, signal: run.abort.signal, emit: (t, d) => emit(run, t, d), tools: {
    think: { description: "Record one reasoning step; it is shown to the scientist as it is written.", parameters: { type: "object", properties: { step: obj }, required: ["step"] },
      handler: ({ step }) => { if (!step || !step.title || !step.text) return { ok: false, errors: ["a step needs a title and a text"] }; step.id = step.id || `S${steps.length + 1}`; steps.push(step); emit(run, "step", { step }); return { ok: true, result: { recorded: steps.length }, summary: `${step.id} · ${step.title}` }; } },
    check_model: { description: "Run the guards on a draft model and scene; returns the report.", parameters: { type: "object", properties: { model: obj, scene: obj }, required: ["model"] },
      handler: ({ model: m, scene }) => { const g = guarded(m, scene); return { ok: guardsPass(g), result: { guards: report(g), units: (g.find(x => x.id === "G2") || {}).rows }, summary: `${g.filter(x => x.ok).length}/${g.length} guards pass` }; } },
    simulate: { description: "Run the solver on a draft model at one value of the swept variable; returns the measured values and the claim.", parameters: { type: "object", properties: { model: obj, at: { type: "number" } }, required: ["model"] },
      handler: ({ model: m, at }) => { const g = guarded(m, null); if (!g.slice(0, 2).every(x => x.ok)) return { ok: false, errors: g.slice(0, 2).filter(x => !x.ok).map(x => `${x.id}: ${x.detail}`) }; const sys = E.compileModel(m, ex), p = E.point(sys, m, ex, vals, at != null ? at : m.sweep.to, m.solver.dt); return { ok: true, result: { at: p.x, measured: p.display, predicted: p.predicted, claim: p.claim }, summary: `measured ${JSON.stringify(p.display)}` }; } },
    submit_model: { final: true, description: "Submit the final model and scene; accepted only when every guard passes.", parameters: { type: "object", properties: { model: obj, scene: obj }, required: ["model", "scene"] },
      handler: ({ model: m, scene }) => {
        const errs = [];
        if (steps.length < 3) errs.push("write your reasoning with think (at least 3 steps) before submitting");
        critical.filter(id => !(m.not_assumed || []).includes(id)).forEach(id => errs.push(`critical assumption ${id} must be listed in model.not_assumed and kept out of the dynamics`));
        let g = []; try { g = guarded(m, scene); } catch (e) { errs.push(e.message); }
        g.filter(x => !x.ok && !x.skip).forEach(x => errs.push(`${x.id} ${x.name}: ${x.detail}`));
        if (!errs.length && !guardsPass(g)) errs.push("guards G1–G4 must pass");
        return errs.length ? { ok: false, errors: errs } : { ok: true, value: { model: m, scene }, summary: `${m.equations.length} equations, ${(scene.objects || []).length} scene objects, ${g.length} guards pass` };
      } }
  } });
  Object.assign(h, { reasoning: { schema: "prelab.reasoning/0.1", steps }, model: out.value.model, scene: out.value.scene, eqEdits: {}, bindings: [], rejectedRefs: [], sweep: null, validation: null });
  S.audit("ai", h.id, "Derived the model", `${h.model.equations.length} equations, ${steps.length} reasoning steps, ${out.repairs} repairs`);
  return { equations: h.model.equations.length, steps: steps.length, repairs: out.repairs };
}

/* ---------- phase 5 · cross-reference ---------- */
async function references(h, run, llm) {
  const ex = S.extractionNow(h), m = S.modelNow(h), pf = D.prefilter(ex, m);
  emit(run, "candidates", { candidates: pf.candidates.map(c => ({ id: c.card.id, score: c.score, why: c.why, trust: c.card.trust })), excluded: pf.excluded });
  if (!pf.candidates.length) {
    Object.assign(h, { bindings: [], rejectedRefs: pf.excluded.map(x => ({ reference: x.id, reason: x.reason, by: "prefilter" })) });
    S.audit("system", h.id, "No reference matches the model's dimensions", `${pf.excluded.length} excluded`);
    return { bindings: 0, note: "no candidate reference: the verdict will be inconclusive until one is curated or uploaded" };
  }
  const summary = { measured: ex.claim.quantity, swept: m.sweep, variables: ex.variables.map(v => ({ symbol: v.symbol, name: v.name, unit: v.unit, role: v.role, value: v.value })), assumptions: ex.assumptions.map(a => ({ id: a.id, text: a.text })) };
  const messages = [{ role: "system", content: P.REFERENCES }, { role: "user", content: `Model:\n${JSON.stringify(summary, null, 2)}\n\nShortlisted references (already matching by dimension):\n${JSON.stringify(pf.candidates.map(c => c.card), null, 2)}` }];
  const out = await runAgent({ llm, messages, signal: run.abort.signal, emit: (t, d) => emit(run, t, d), tools: {
    submit_bindings: { final: true, description: "Submit the bindings and the rejected references.", parameters: { type: "object", properties: { bindings: { type: "array", items: { type: "object" } }, rejected: { type: "array", items: { type: "object" } } }, required: ["bindings"] },
      handler: ({ bindings = [], rejected = [] }) => {
        const shortlisted = new Set(pf.candidates.map(c => c.card.id)), errs = [], checks = [];
        for (const b of bindings) {
          if (!shortlisted.has(b.reference)) { errs.push(`${b.reference}: not on the shortlist`); continue; }
          const g = D.checkBinding(b, ex, m); checks.push(g);
          g.rows.filter(r => !r.ok).forEach(r => errs.push(`${b.reference} · ${r.check}: ${r.detail}`));
        }
        const decided = new Set([...bindings.map(b => b.reference), ...rejected.map(r => r.reference)]);
        pf.candidates.forEach(c => { if (!decided.has(c.card.id)) errs.push(`${c.card.id}: bind it or reject it with a reason`); });
        rejected.forEach(r => { if (!r.reason) errs.push(`${r.reference}: a rejection needs a reason`); });
        checks.forEach(g => emit(run, "guard", { id: "G8", reference: g.reference, ok: g.ok, rows: g.rows }));
        return errs.length ? { ok: false, errors: errs } : { ok: true, value: { bindings, rejected, checks }, summary: `${bindings.length} bound, ${rejected.length} rejected` };
      } }
  } });
  Object.assign(h, { bindings: out.value.bindings.map(b => Object.assign({}, b, { g8: out.value.checks.find(g => g.reference === b.reference) })), rejectedRefs: out.value.rejected.map(r => Object.assign({ by: "ai" }, r)), refDecisions: {}, validation: null });
  S.audit("ai", h.id, "Cross-referenced trusted data", `${h.bindings.length} bound (${h.bindings.map(b => b.reference).join(", ")}), ${h.rejectedRefs.length} rejected, ${out.repairs} repairs`);
  return { bindings: h.bindings.length, rejected: h.rejectedRefs.length, repairs: out.repairs };
}

/* ---------- chat ---------- */
export function contextFor(h) {
  const m = S.modelNow(h);
  return {
    hypothesis: h.text, extraction: S.extractionNow(h), reasoning: h.reasoning, model: m,
    guards: m ? report(guardModel(S.extractionNow(h), m, h.scene, h.text, S.valuesOf(h))) : null,
    references: h.bindings.map(b => ({ reference: b.reference, why: b.why, caveats: b.caveats })),
    validation: h.validation ? { verdict: h.validation.verdict, threshold: h.validation.threshold, worst: h.validation.worst, references: h.validation.references.map(r => ({ reference: r.reference, pass: r.pass, chi2N: r.chi2N, maxRelErr: r.maxRelErr })) } : null
  };
}
// keep only references that exist in the context; unknown ids are stripped
export function checkRefs(text, h) {
  const m = S.modelNow(h) || { equations: [] }, ex = h.extraction || { assumptions: [] };
  const known = new Set([...m.equations.map(e => e.id), ...ex.assumptions.map(a => a.id), ...((h.reasoning || {}).steps || []).map(s => s.id), "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", ...h.bindings.map(b => b.reference), "R1", "D1"]);
  const stripped = [];
  const clean = text.replace(/\[([\w.-]+)\]/g, (all, id) => known.has(id) ? all : (stripped.push(id), ""));
  return { text: clean, stripped };
}
async function chat(h, run, llm, question) {
  const prior = h.chat.slice(-8).map(c => ({ role: c.who === "you" ? "user" : "assistant", content: c.text }));
  const messages = [{ role: "system", content: P.CHAT }, { role: "user", content: `Context:\n${JSON.stringify(contextFor(h))}` }, { role: "assistant", content: "Understood. Ask me about this hypothesis." }, ...prior, { role: "user", content: question }];
  const resp = await llm.chat({ messages, signal: run.abort.signal, onDelta: text => emit(run, "token", { text }) });
  const { text, stripped } = checkRefs(resp.content, h);
  h.chat.push({ who: "you", text: question, t: new Date().toISOString() }, { who: "ai", text, t: new Date().toISOString(), stripped });
  S.audit("ai", h.id, "Answered a question", question.slice(0, 120));
  return { answer: text, stripped };
}

/* ---------- running a stage ---------- */
const STAGES = { extract, model, references, chat };
export async function runStage(stage, run, arg) {
  run.abort = new AbortController();
  try {
    const h = S.get(run.hypothesis); if (!h) throw new Error("hypothesis not found");
    const llm = createLLM(stage);
    if (llm.mode === "recorded" && !/pendul/i.test(h.text)) throw new Error("Recorded mode only knows the pendulum example. Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL in .env to analyse any hypothesis.");
    emit(run, "start", { stage, mode: llm.mode });
    const result = await STAGES[stage](h, run, llm, arg);
    S.save(h);
    finish(run, "done", { result });
  } catch (e) {
    if (run.abort.signal.aborted) finish(run, "stopped");
    else { finish(run, "error", { error: e.message }); S.audit("system", run.hypothesis, `Stage ${stage} failed`, e.message); }
  }
}
