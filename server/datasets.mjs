// Trusted references and how a model is cross-referenced with them (phase 5, Validation).
//
//   datasets/<id>/meta.json   prelab.dataset/0.1: what the data is, units, σ, fixed conditions, provenance
//   datasets/<id>/data.csv    the numbers (tables only); its SHA-256 is pinned in meta.json
//
// Two kinds: "table" (measured or published values) and "analytic" (a closed-form solution written in
// CORE's expression language, verified at load against published spot checks).
//
// Cross-referencing has four steps, and the language model is in only one of them:
//   1 prefilter (code)    keep references whose columns have the dimensions of the claim's measured
//                         quantity and of the swept variable; rank by tags and domain overlap
//   2 bind (AI)           the model reads the shortlisted *cards* (metadata + 3 sample rows, never the
//                         full data) and proposes a binding: which column is which model symbol, which
//                         fixed condition sets which parameter, and why the reference applies
//   3 check (code, G8)    dimensions match, the swept variable and the measured quantity are bound,
//                         every fixed condition is bound or declared unmodelled, the domains overlap
//   4 compare (code)      the solver runs at every reference point under the reference's conditions;
//                         χ²/N for tables with σ, max relative error for analytic references
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CONFIG } from "./config.mjs";
import { CORE } from "./core.mjs";
import { parseUnit, knownUnit, dimEq, dimStr, toSI, fromSI } from "./units.mjs";
import * as E from "./engine.mjs";

export const COUNTS = new Set(["curated", "analytic-verified", "uploaded"]); // trust levels that can validate a model
const sha256 = b => crypto.createHash("sha256").update(b).digest("hex");

export function parseCSV(text) {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("#"));
  const header = lines.shift().split(",").map(s => s.trim());
  const rows = lines.map((l, i) => { const cells = l.split(",").map(s => s.trim()); if (cells.length !== header.length) throw new Error(`row ${i + 2}: ${cells.length} cells, header has ${header.length}`); return Object.fromEntries(header.map((h, j) => [h, Number(cells[j])])); });
  rows.forEach((r, i) => Object.entries(r).forEach(([k, v]) => { if (!Number.isFinite(v)) throw new Error(`row ${i + 2}, column ${k}: not a number`); }));
  return { header, rows };
}

export function validateMeta(meta, csvText) {
  const errs = [];
  if (meta.schema !== "prelab.dataset/0.1") errs.push("schema must be prelab.dataset/0.1");
  if (!/^[\w.-]+$/.test(meta.id || "")) errs.push("id must be letters, digits, - _ .");
  if (!["table", "analytic"].includes(meta.kind)) errs.push("kind must be table or analytic");
  if (!meta.title) errs.push("title is required");
  if (!meta.provenance || !meta.provenance.source) errs.push("provenance.source is required");
  const unitOk = (where, u) => { if (!knownUnit(u)) errs.push(`${where}: unknown unit “${u}”`); };
  (meta.fixed || []).forEach(f => { unitOk(`fixed ${f.name}`, f.unit); if (!Number.isFinite(f.value)) errs.push(`fixed ${f.name}: value must be a number`); });
  if (meta.kind === "table") {
    const cols = meta.columns || [];
    if (!cols.some(c => c.role === "independent") || !cols.some(c => c.role === "measured")) errs.push("a table needs an independent and a measured column");
    cols.forEach(c => unitOk(`column ${c.name}`, c.unit));
    if (csvText != null) {
      try { const { header } = parseCSV(csvText); cols.forEach(c => { if (!header.includes(c.name)) errs.push(`column ${c.name} is not in data.csv`); if (typeof c.sigma === "string" && !header.includes(c.sigma)) errs.push(`σ column ${c.sigma} is not in data.csv`); }); }
      catch (e) { errs.push("data.csv: " + e.message); }
    }
  } else if (meta.kind === "analytic") {
    (meta.inputs || []).forEach(i => unitOk(`input ${i.name}`, i.unit));
    if (!meta.output) errs.push("analytic references need an output"); else unitOk("output", meta.output.unit);
    try {
      const names = new Set([...(meta.inputs || []), ...(meta.fixed || [])].map(x => x.name));
      CORE.symbols(CORE.parse(meta.expression)).forEach(s => { if (!names.has(s)) errs.push(`expression uses “${s}”, which is not an input or a fixed condition`); });
    } catch (e) { errs.push("expression: " + e.message); }
  }
  return errs;
}

/* ---------- the registry ---------- */
function loadDir(dir, origin) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return out; }
  for (const name of names) {
    const base = path.join(dir, name);
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(base, "meta.json"), "utf8"));
      const csv = meta.kind === "table" ? fs.readFileSync(path.join(base, "data.csv")) : null;
      out.push(prepare(meta, csv, origin));
    } catch (e) { out.push({ id: name, title: name, status: "broken", errors: [e.message], trust: "broken", origin }); }
  }
  return out;
}
export function prepare(meta, csvBuf, origin) {
  const ds = Object.assign({}, meta, { origin, errors: validateMeta(meta, csvBuf && csvBuf.toString("utf8")) });
  if (meta.kind === "table" && csvBuf) {
    ds.sha256 = sha256(csvBuf);
    ds.intact = !meta.provenance.sha256 || meta.provenance.sha256 === ds.sha256;
    if (!ds.errors.length) ds.rows = parseCSV(csvBuf.toString("utf8")).rows;
  }
  if (meta.kind === "analytic" && !ds.errors.length) ds.verification = verifyAnalytic(meta);
  ds.trust = effectiveTrust(ds);
  return ds;
}
// analytic references earn trust only by reproducing published values at load time
export function verifyAnalytic(meta) {
  const checks = ((meta.verification || {}).checks || []).map(c => {
    const env = {};
    [...(meta.inputs || []), ...(meta.fixed || [])].forEach(x => { const v = c.inputs[x.name] != null ? c.inputs[x.name] : x.value; if (v != null) env[x.name] = toSI(v, x.unit); });
    const got = fromSI(CORE.evaluate(meta.expression, env), meta.output.unit), rel = Math.abs(got - c.expect) / Math.abs(c.expect);
    return { inputs: c.inputs, expect: c.expect, got, rel, ok: rel <= (c.rtol || 1e-9) };
  });
  return { source: (meta.verification || {}).source || "", checks, ok: checks.length > 0 && checks.every(c => c.ok) };
}
function effectiveTrust(ds) {
  if (ds.errors && ds.errors.length) return "broken";
  if (ds.kind === "table" && ds.intact === false) return "tampered";
  if (ds.kind === "analytic") return ds.verification && ds.verification.ok ? "analytic-verified" : "unverified";
  if (ds.origin === "upload") return "uploaded";
  return ds.trust === "curated" && ds.provenance && ds.provenance.citation && ds.provenance.curator ? "curated" : ds.trust === "illustrative" ? "illustrative" : "unverified";
}
let REGISTRY = null;
export function registry(reload = false) {
  if (!REGISTRY || reload) REGISTRY = [...loadDir(CONFIG.datasetsDir, "library"), ...loadDir(path.join(CONFIG.dataDir, "uploads"), "upload")];
  return REGISTRY;
}
export const byId = id => registry().find(d => d.id === id);

export function saveUpload(meta, csvText) {
  const m = Object.assign({}, meta, { schema: "prelab.dataset/0.1", kind: "table", trust: "uploaded" });
  m.provenance = Object.assign({ source: "uploaded by the scientist" }, meta.provenance || {}, { sha256: sha256(Buffer.from(csvText)), uploaded: new Date().toISOString() });
  const errs = validateMeta(m, csvText);
  if (errs.length) return { errors: errs };
  if (byId(m.id)) return { errors: [`a reference with id ${m.id} already exists`] };
  const dir = path.join(CONFIG.dataDir, "uploads", m.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(m, null, 2));
  fs.writeFileSync(path.join(dir, "data.csv"), csvText);
  registry(true);
  return { dataset: card(byId(m.id)) };
}

/* ---------- columns, domains, cards ---------- */
const xCols = ds => ds.kind === "table" ? ds.columns.filter(c => c.role === "independent") : ds.inputs || [];
const yCols = ds => ds.kind === "table" ? ds.columns.filter(c => c.role === "measured") : ds.output ? [ds.output] : [];
const colDims = c => knownUnit(c.unit) ? parseUnit(c.unit).d : null;
function domainOf(ds, col) {
  if (ds.kind === "table" && ds.rows) { const xs = ds.rows.map(r => r[col.name]); return [Math.min(...xs), Math.max(...xs)]; }
  return col.range || null;
}
// What the language model sees: metadata and three sample rows, never the full data
export function card(ds) {
  const describe = c => ({ name: c.name, quantity: c.quantity, unit: c.unit, dimension: dimStr(colDims(c)), role: c.role, sigma: c.sigma, domain: domainOf(ds, c) || undefined });
  return {
    id: ds.id, kind: ds.kind, title: ds.title, trust: ds.trust, counts_for_validation: COUNTS.has(ds.trust), tags: ds.tags || [], description: ds.description || "",
    columns: ds.kind === "table" ? ds.columns.map(describe) : undefined,
    inputs: ds.kind === "analytic" ? (ds.inputs || []).map(describe) : undefined, output: ds.kind === "analytic" ? describe(ds.output) : undefined,
    expression: ds.kind === "analytic" ? ds.expression : undefined,
    fixed: (ds.fixed || []).map(f => ({ name: f.name, quantity: f.quantity, unit: f.unit, value: f.value })),
    assumptions: ds.assumptions || [], sample_rows: ds.rows ? ds.rows.slice(0, 3) : undefined, n_rows: ds.rows ? ds.rows.length : undefined,
    provenance: ds.provenance ? { source: ds.provenance.source, citation: ds.provenance.citation, license: ds.provenance.license } : undefined
  };
}

/* ---------- step 1 · prefilter (code) ---------- */
const words = s => new Set(String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2));
export function prefilter(ex, model, limit = 8) {
  const V = E.varMap(ex), ySym = ex.claim && ex.claim.quantity, xSym = model.sweep && model.sweep.variable;
  const yD = V[ySym] && parseUnit(V[ySym].unit).d, xD = V[xSym] && parseUnit(V[xSym].unit).d;
  const topic = new Set([...words(ex.system), ...words(ex.field), ...words(ex.claim && ex.claim.statement), ...ex.variables.flatMap(v => [...words(v.name)])]);
  const candidates = [], excluded = [];
  for (const ds of registry()) {
    if (["broken", "tampered"].includes(ds.trust)) { excluded.push({ id: ds.id, reason: `not usable: ${ds.trust}${ds.errors && ds.errors.length ? " (" + ds.errors.join("; ") + ")" : ""}` }); continue; }
    const ys = yCols(ds).filter(c => dimEq(colDims(c), yD)), xs = xCols(ds).filter(c => dimEq(colDims(c), xD));
    if (!ys.length) { excluded.push({ id: ds.id, reason: `no measured column with the dimension of ${ySym} (${dimStr(yD)})` }); continue; }
    if (!xs.length) { excluded.push({ id: ds.id, reason: `no independent column with the dimension of ${xSym} (${dimStr(xD)})` }); continue; }
    const tagHits = (ds.tags || []).filter(t => [...words(t)].some(w => topic.has(w)));
    const dom = domainOf(ds, xs[0]), sw = model.sweep, lo = toSI(sw.from, V[xSym].unit), hi = toSI(sw.to, V[xSym].unit);
    const d = dom && [toSI(dom[0], xs[0].unit), toSI(dom[1], xs[0].unit)];
    const overlap = d ? Math.max(0, Math.min(d[1], hi) - Math.max(d[0], lo)) / Math.max(1e-12, hi - lo) : 0.5;
    candidates.push({ score: +(2 + tagHits.length + Math.min(1, overlap) + (COUNTS.has(ds.trust) ? 1 : 0)).toFixed(2), why: `dimensions match (${xs[0].name} → ${xSym}, ${ys[0].name} → ${ySym}); tags: ${tagHits.join(", ") || "none"}; domain overlap ${Math.round(Math.min(1, overlap) * 100)}%`, card: card(ds) });
  }
  candidates.sort((a, b) => b.score - a.score);
  return { target: { x: { symbol: xSym, dimension: dimStr(xD) }, y: { symbol: ySym, dimension: dimStr(yD) } }, candidates: candidates.slice(0, limit), excluded };
}

/* ---------- step 3 · G8, the binding guard (code) ---------- */
// binding: { reference, x: {name, symbol}, y: {name, symbol}, inputs: [{name, symbol}], conditions: [{name, symbol}],
//            unmodelled: [{name, reason}], why, caveats: [] }
export function checkBinding(b, ex, model) {
  const rows = [], V = E.varMap(ex), add = (check, ok, detail) => rows.push({ check, ok: !!ok, detail });
  const ds = byId(b && b.reference);
  add("reference exists and is usable", ds && !["broken", "tampered"].includes(ds.trust), ds ? `${ds.id} · trust ${ds.trust}` : `no reference “${b && b.reference}”`);
  if (!ds) return { id: "G8", reference: b && b.reference, ok: false, rows };
  const symDims = s => V[s] && knownUnit(V[s].unit) ? parseUnit(V[s].unit).d : null;
  const bindOk = (label, pair, pool, mustBe) => {
    const col = pair && pool.find(c => c.name === pair.name);
    if (!col) return add(label, false, `“${pair && pair.name}” is not one of ${pool.map(c => c.name).join(", ")}`);
    if (!V[pair.symbol]) return add(label, false, `model has no symbol “${pair.symbol}”`);
    if (mustBe && pair.symbol !== mustBe) return add(label, false, `must be bound to ${mustBe}, got ${pair.symbol}`);
    add(label, dimEq(colDims(col), symDims(pair.symbol)), `${col.name} [${col.unit}, ${dimStr(colDims(col))}] → ${pair.symbol} [${V[pair.symbol].unit}, ${dimStr(symDims(pair.symbol))}]`);
  };
  bindOk("swept variable ← x", b.x, xCols(ds), model.sweep && model.sweep.variable);
  bindOk("measured quantity ← y", b.y, yCols(ds), ex.claim && ex.claim.quantity);
  if (b.y && model.measure && !model.measure[b.y.symbol]) add("measured quantity ← y", false, `${b.y.symbol} is not measured by the model`);
  if (ds.kind === "analytic") {
    const free = (ds.inputs || []).filter(i => !b.x || i.name !== b.x.name);
    free.forEach(i => { const p = (b.inputs || []).find(x => x.name === i.name); if (!p) add(`input ${i.name} bound`, false, `analytic input ${i.name} (${i.quantity}) is not bound to a model symbol`); else bindOk(`input ${i.name} bound`, p, [i]); });
  }
  for (const f of ds.fixed || []) {
    const p = (b.conditions || []).find(x => x.name === f.name), u = (b.unmodelled || []).find(x => x.name === f.name);
    if (p) bindOk(`condition ${f.name} = ${f.value} ${f.unit}`, p, [f]);
    else if (u && u.reason) add(`condition ${f.name} = ${f.value} ${f.unit}`, true, `declared not in the model: ${u.reason} (shown as a caveat)`);
    else add(`condition ${f.name} = ${f.value} ${f.unit}`, false, "the reference was recorded under this condition; bind it to a model symbol or declare it unmodelled with a reason");
  }
  if (ds.kind === "table") {
    const yc = b.y && ds.columns.find(c => c.name === b.y.name);
    add("uncertainty σ available", yc && yc.sigma != null, yc && yc.sigma != null ? `σ = ${yc.sigma}${typeof yc.sigma === "number" ? " " + yc.unit : " (column)"}` : "no σ: the comparison would be qualitative only");
  }
  const xc = b.x && xCols(ds).find(c => c.name === b.x.name);
  if (xc && V[b.x.symbol]) {
    const n = ds.kind === "table" ? inDomain(ds, b, ex, model).length : null, dom = domainOf(ds, xc);
    if (ds.kind === "table") add("enough points inside the swept domain", n >= 3, `${n} of ${ds.rows.length} points between ${model.sweep.from} and ${model.sweep.to} ${V[b.x.symbol].unit}`);
    else add("valid over the swept domain", !dom || (toSI(dom[0], xc.unit) <= toSI(model.sweep.from, V[b.x.symbol].unit) + 1e-12 && toSI(dom[1], xc.unit) >= toSI(model.sweep.to, V[b.x.symbol].unit) - 1e-12), dom ? `reference valid for ${dom.join("–")} ${xc.unit}` : "no stated limit");
  }
  add("the AI explained why it applies", b.why && b.why.length > 10, b.why || "no reason given");
  return { id: "G8", reference: ds.id, trust: ds.trust, counts: COUNTS.has(ds.trust), ok: rows.every(r => r.ok), rows };
}
function inDomain(ds, b, ex, model) {
  const V = E.varMap(ex), xc = ds.columns.find(c => c.name === b.x.name), u = V[b.x.symbol].unit;
  return ds.rows.map(r => ({ r, x: fromSI(toSI(r[xc.name], xc.unit), u) })).filter(p => p.x >= model.sweep.from - 1e-9 && p.x <= model.sweep.to + 1e-9);
}

/* ---------- step 4 · compare (code) ---------- */
export function compare(b, sys, model, ex, vals) {
  const ds = byId(b.reference), V = E.varMap(ex), dt = model.solver.dt;
  // the reference's fixed conditions override the scientist's values, for this comparison only
  const overrides = {};
  for (const c of b.conditions || []) { const f = ds.fixed.find(x => x.name === c.name); overrides[c.symbol] = fromSI(toSI(f.value, f.unit), V[c.symbol].unit); }
  const ySym = b.y.symbol, yUnit = V[ySym].unit;
  if (ds.kind === "table") {
    const yc = ds.columns.find(c => c.name === b.y.name);
    const pts = inDomain(ds, b, ex, model).map(({ r, x }) => {
      const p = E.point(sys, model, ex, vals, x, dt, overrides), sim = p.measured[ySym], obs = toSI(r[yc.name], yc.unit);
      const sigma = yc.sigma == null ? null : (typeof yc.sigma === "number" ? yc.sigma : r[yc.sigma]) * parseUnit(yc.unit).f;
      return { x, observed: fromSI(obs, yUnit), simulated: fromSI(sim, yUnit), z: sigma ? (obs - sim) / sigma : null };
    });
    const zs = pts.map(p => p.z).filter(z => z != null), chi2N = zs.length ? zs.reduce((s, z) => s + z * z, 0) / zs.length : null;
    return { reference: ds.id, kind: "table", trust: ds.trust, counts: COUNTS.has(ds.trust), overrides, points: pts, n: pts.length, chi2N, maxAbsZ: zs.length ? Math.max(...zs.map(Math.abs)) : null, within2: zs.filter(z => Math.abs(z) <= 2).length, pass: chi2N != null ? chi2N <= 2 : null, rule: "χ²/N ≤ 2" };
  }
  const f = CORE.compile(CORE.parse(ds.expression)), sw = model.sweep, pts = [];
  for (let x = sw.from; x <= sw.to + 1e-9; x += sw.step) {
    const p = E.point(sys, model, ex, vals, +x.toPrecision(12), dt, overrides);
    const envM = E.envOf(ex, Object.assign({}, vals, overrides, { [sw.variable]: +x.toPrecision(12) })), envR = {};
    (ds.fixed || []).forEach(fx => { envR[fx.name] = toSI(fx.value, fx.unit); });
    (b.inputs || []).forEach(i => { envR[i.name] = envM[i.symbol]; });
    envR[b.x.name] = envM[b.x.symbol];
    const ref = f(envR), sim = p.measured[ySym];
    pts.push({ x: +x.toPrecision(12), reference: fromSI(ref, yUnit), simulated: fromSI(sim, yUnit), relErr: Math.abs(sim - ref) / Math.abs(ref) });
  }
  const maxRel = Math.max(...pts.map(p => p.relErr)), tol = ds.tolerance || 1e-6;
  return { reference: ds.id, kind: "analytic", trust: ds.trust, counts: COUNTS.has(ds.trust), overrides, points: pts, n: pts.length, maxRelErr: maxRel, pass: maxRel <= tol, rule: `max relative error ≤ ${tol}` };
}
