// Persistence without a database: one JSON file per hypothesis in data/hypotheses/, written
// atomically, and a hash-chained audit trail in data/audit.jsonl (same idea as the page's trail).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CONFIG } from "./config.mjs";

const HYP = () => path.join(CONFIG.dataDir, "hypotheses");
const AUDIT = () => path.join(CONFIG.dataDir, "audit.jsonl");
const sha256 = s => crypto.createHash("sha256").update(s).digest("hex");
const clone = o => JSON.parse(JSON.stringify(o));

export function init() { fs.mkdirSync(HYP(), { recursive: true }); fs.mkdirSync(path.join(CONFIG.dataDir, "uploads"), { recursive: true }); }

function writeAtomic(file, text) {
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export function newId() {
  const d = new Date();
  return `H-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${crypto.randomBytes(3).toString("hex")}`;
}
export function create(text, user) {
  const h = {
    id: newId(), created: new Date().toISOString(), user, text,
    extraction: null, edits: {}, approved: false,          // phase 2
    reasoning: null, model: null, scene: null, eqEdits: {}, // phase 3
    chat: [],
    bindings: [], rejectedRefs: [], refDecisions: {},     // phase 5 (references)
    sweep: null, validation: null, revision: null,         // phase 5–6
    sealed: [], runs: []
  };
  save(h);
  return h;
}
export function get(id) {
  if (!/^[\w-]+$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(HYP(), id + ".json"), "utf8")); } catch { return null; }
}
export function save(h) { h.updated = new Date().toISOString(); writeAtomic(path.join(HYP(), h.id + ".json"), JSON.stringify(h, null, 2)); return h; }
export function list() {
  let files = [];
  try { files = fs.readdirSync(HYP()).filter(f => f.endsWith(".json")); } catch { /* none yet */ }
  return files.map(f => { try { const h = JSON.parse(fs.readFileSync(path.join(HYP(), f), "utf8")); return { id: h.id, created: h.created, updated: h.updated, text: h.text.slice(0, 160), verdict: h.validation && h.validation.verdict }; } catch { return null; } })
    .filter(Boolean).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
}

/* ---------- the current view: the AI's output plus the scientist's edits ---------- */
export function extractionNow(h) {
  if (!h.extraction) return null;
  const o = clone(h.extraction);
  o.variables.forEach(v => { const e = h.edits[v.symbol]; if (e) { v.value = e.to; v.edited = { by: "scientist", from: e.from, reason: e.reason || undefined }; } });
  if (h.approved) o.review = { status: "approved", edits: Object.keys(h.edits).length };
  return o;
}
export function modelNow(h) {
  if (!h.model) return null;
  const m = clone(h.model);
  m.equations.forEach(e => { const x = h.eqEdits[e.id]; if (x) { e.rhs = x.to; e.edited = { by: "scientist", from: x.from }; } });
  return m;
}
export function valuesOf(h) {
  const ex = h.extraction; if (!ex) return {};
  return Object.fromEntries(ex.variables.filter(v => v.value != null).map(v => [v.symbol, h.edits[v.symbol] ? h.edits[v.symbol].to : v.value]));
}

/* ---------- audit trail ---------- */
let lastHash = null;
function tail() {
  if (lastHash) return lastHash;
  try { const lines = fs.readFileSync(AUDIT(), "utf8").trim().split("\n"); lastHash = JSON.parse(lines[lines.length - 1]).hash; }
  catch { lastHash = "0".repeat(64); }
  return lastHash;
}
export function audit(actor, hypothesis, action, detail = "") {
  const entry = { t: new Date().toISOString(), actor, hypothesis: hypothesis || null, action, detail: String(detail).slice(0, 500), prev: tail() };
  entry.hash = sha256(entry.prev + JSON.stringify({ t: entry.t, actor, hypothesis: entry.hypothesis, action, detail: entry.detail }));
  fs.appendFileSync(AUDIT(), JSON.stringify(entry) + "\n");
  lastHash = entry.hash;
  return entry;
}
export function auditLog(hypothesis) {
  let lines = [];
  try { lines = fs.readFileSync(AUDIT(), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { /* empty */ }
  // verify the chain: each entry's hash covers its content and the previous hash
  let prev = "0".repeat(64), intact = true;
  for (const e of lines) {
    const h = sha256(e.prev + JSON.stringify({ t: e.t, actor: e.actor, hypothesis: e.hypothesis, action: e.action, detail: e.detail }));
    if (e.prev !== prev || h !== e.hash) intact = false;
    prev = e.hash;
  }
  return { intact, entries: hypothesis ? lines.filter(e => e.hypothesis === hypothesis) : lines };
}
