// Prelab server (Node 24, no dependencies). Routes follow the page's architecture:
// the six pipeline phases and the Evidence group. index.html is served as it is (the recorded demo).
//
//   node server/server.mjs            then http://localhost:8787/ (sign in with the account in .env)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { CONFIG, llmMode, llmConfigured } from "./config.mjs";
import { CORE } from "./core.mjs";
import * as A from "./auth.mjs";
import * as S from "./store.mjs";
import * as R from "./runs.mjs";
import * as D from "./datasets.mjs";
import * as Rep from "./report.mjs";
import * as P from "./prompts.mjs";
import { runStage } from "./stages.mjs";
import { pathToFileURL } from "node:url";

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const need = (cond, status, msg) => { if (!cond) throw new HttpError(status, msg); };

/* ---------- helpers ---------- */
function json(res, status, body, headers = {}) {
  const s = JSON.stringify(body);
  res.writeHead(status, Object.assign({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, headers));
  res.end(s);
}
async function readBody(req, limit = 6 * 1024 * 1024) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new HttpError(413, "request too large"); chunks.push(c); }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  if ((req.headers["content-type"] || "").includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  try { return JSON.parse(text); } catch { throw new HttpError(400, "body must be JSON"); }
}
function file(res, p, type) {
  fs.readFile(p, (err, buf) => {
    if (err) return json(res, 404, { error: "not found" });
    res.writeHead(200, { "content-type": type, "cache-control": "no-cache" }); res.end(buf);
  });
}
const hyp = id => { const h = S.get(id); if (!h) throw new HttpError(404, `no hypothesis ${id}`); return h; };
const busy = h => R.getRun(h.runs[h.runs.length - 1] || "");
function startRun(h, stage, arg) {
  const last = busy(h);
  need(!last || last.status !== "running", 409, `a ${last && last.stage} run is still going on this hypothesis (${last && last.id})`);
  const run = R.createRun(h.id, stage);
  h.runs.push(run.id); S.save(h);
  setImmediate(() => runStage(stage, run, arg));
  return { run: R.publicRun(run), events: `/api/runs/${run.id}/events` };
}
function view(h) {
  return {
    id: h.id, created: h.created, updated: h.updated, text: h.text, status: Rep.status(h),
    extraction: S.extractionNow(h), edits: h.edits, approved: h.approved, notTestable: h.notTestable || null,
    reasoning: h.reasoning, model: S.modelNow(h), scene: h.scene, eqEdits: h.eqEdits,
    references: { bindings: h.bindings, rejected: h.rejectedRefs, decisions: h.refDecisions },
    validation: h.validation, revision: h.revision, sealed: h.sealed, chat: h.chat, runs: h.runs.slice(-10)
  };
}

/* ---------- routes ---------- */
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), handler, ...opts });

// sign-in (public)
route("POST", "/api/login", async (req, res) => {
  const b = await readBody(req);
  need(A.authConfigured(), 503, "Sign-in is not configured: set PRELAB_USERNAME and PRELAB_PASSWORD in .env");
  const token = A.login(b.username, b.password);
  if (!token) { S.audit("system", null, "Failed sign-in", String(b.username || "").slice(0, 40)); throw new HttpError(401, "wrong username or password"); }
  S.audit(CONFIG.username, null, "Signed in");
  if (b.form) { res.writeHead(303, { location: "/", "set-cookie": A.sessionCookie(token) }); return res.end(); }
  json(res, 200, { user: CONFIG.username, token }, { "set-cookie": A.sessionCookie(token) });
}, { public: true });
route("POST", "/api/logout", (req, res) => { A.logout(A.tokenOf(req)); json(res, 200, { ok: true }, { "set-cookie": A.clearCookie() }); }, { public: true });
route("GET", "/api/health", (req, res) => json(res, 200, { ok: true }), { public: true });
route("GET", "/api/me", (req, res, p, user) => json(res, 200, { user }));

route("GET", "/api/status", (req, res) => {
  const tests = CORE.selfTest();
  json(res, 200, { ai: { mode: llmMode(), configured: llmConfigured(), model: CONFIG.llm.model || null, base_url: CONFIG.llm.baseUrl || null }, core: { selftests: `${tests.filter(t => t.ok).length}/${tests.length}` }, datasets: D.registry().map(d => ({ id: d.id, trust: d.trust })) });
});
route("GET", "/api/pipeline", (req, res) => json(res, 200, { phases: Rep.PHASES, evidence: Rep.EVIDENCE }));
route("GET", "/api/prompts", (req, res) => json(res, 200, P.ALL));

// 1 · Hypothesis
route("GET", "/api/hypotheses", (req, res) => json(res, 200, { hypotheses: S.list() }));
route("POST", "/api/hypotheses", async (req, res, p, user) => {
  const { text } = await readBody(req);
  need(typeof text === "string" && text.trim().length >= 20, 400, "write the hypothesis in at least a sentence (20 characters)");
  const h = S.create(text.trim(), user);
  S.audit(user, h.id, "Submitted a hypothesis", h.text.slice(0, 160));
  json(res, 201, view(h));
});
route("GET", "/api/hypotheses/:id", (req, res, p) => json(res, 200, view(hyp(p.id))));

// 2 · Variables & assumptions
route("POST", "/api/hypotheses/:id/extract", (req, res, p) => json(res, 202, startRun(hyp(p.id), "extract")));
route("PATCH", "/api/hypotheses/:id/extraction", async (req, res, p, user) => {
  const h = hyp(p.id), b = await readBody(req);
  need(h.extraction, 409, "nothing extracted yet");
  const V = Object.fromEntries(h.extraction.variables.map(v => [v.symbol, v]));
  for (const [sym, x] of Object.entries(b.values || {})) {
    const v = V[sym]; need(v && v.value != null, 400, `${sym} has no editable value`);
    if (x === null) { delete h.edits[sym]; S.audit(user, h.id, `Restored ${sym}`, `${v.value} ${v.unit}`); continue; }
    need(Number.isFinite(x), 400, `${sym}: value must be a number`);
    if (x === v.value) delete h.edits[sym]; else h.edits[sym] = { from: v.value, to: x, reason: (b.reasons || {})[sym] || "" };
    S.audit(user, h.id, `Set ${sym} = ${x} ${v.unit}`, `was ${v.value}`);
  }
  if (b.approve) { h.approved = true; S.audit(user, h.id, "Approved the extraction", `${Object.keys(h.edits).length} edits`); }
  if (b.values && Object.keys(b.values).length) { h.validation = null; }
  S.save(h); json(res, 200, view(h));
});

// 3 · Equations & reasoning
route("POST", "/api/hypotheses/:id/model", (req, res, p) => { const h = hyp(p.id); need(h.approved, 409, "approve the extraction first"); json(res, 202, startRun(h, "model")); });
route("PATCH", "/api/hypotheses/:id/model", async (req, res, p, user) => {
  const h = hyp(p.id), b = await readBody(req);
  need(h.model, 409, "no model yet");
  for (const [id, rhs] of Object.entries(b.equations || {})) {
    const e = h.model.equations.find(x => x.id === id); need(e, 400, `no equation ${id}`);
    if (rhs === null || rhs === e.rhs) { delete h.eqEdits[id]; S.audit(user, h.id, `Restored the AI's ${id}`); continue; }
    try { CORE.parse(rhs); } catch (err) { throw new HttpError(400, `${id}: ${err.message}`); }
    h.eqEdits[id] = { from: e.rhs, to: rhs }; S.audit(user, h.id, `Edited ${id}`, rhs);
  }
  h.validation = null; S.save(h);
  json(res, 200, { ...view(h), guards: Rep.guardsOf(h) });
});
route("GET", "/api/hypotheses/:id/guards", (req, res, p) => json(res, 200, { guards: Rep.guardsOf(hyp(p.id)) }));
route("POST", "/api/hypotheses/:id/chat", async (req, res, p) => {
  const h = hyp(p.id), { question } = await readBody(req);
  need(h.model, 409, "derive the model first"); need(typeof question === "string" && question.trim(), 400, "ask a question");
  json(res, 202, startRun(h, "chat", question.trim().slice(0, 1000)));
});

// 4 · Simulation
route("POST", "/api/hypotheses/:id/simulate", async (req, res, p, user) => {
  const h = hyp(p.id), b = await readBody(req);
  need(h.model, 409, "derive the model first");
  let out; try { out = Rep.simulate(h, b.values || {}); } catch (e) { throw new HttpError(409, e.message); }
  if (!h.simulated) { h.simulated = true; S.save(h); }
  S.audit("solver", h.id, "Simulated", `${out.steps} RK4 steps, measured ${JSON.stringify(out.measured)}`);
  json(res, 200, out);
});

// 5 · Validation: cross-reference (AI binds, code checks), then the sweep and the comparison (code)
route("GET", "/api/hypotheses/:id/references/candidates", (req, res, p) => { const h = hyp(p.id); need(h.model, 409, "derive the model first"); json(res, 200, D.prefilter(S.extractionNow(h), S.modelNow(h))); });
route("POST", "/api/hypotheses/:id/references", (req, res, p) => { const h = hyp(p.id); need(h.model, 409, "derive the model first"); json(res, 202, startRun(h, "references")); });
route("PATCH", "/api/hypotheses/:id/references", async (req, res, p, user) => {
  const h = hyp(p.id), b = await readBody(req);
  for (const [id, d] of Object.entries(b.decisions || {})) {
    need(h.bindings.some(x => x.reference === id), 400, `${id} is not bound`); need(["accepted", "rejected"].includes(d), 400, "decision is accepted or rejected");
    h.refDecisions[id] = d; S.audit(user, h.id, `${d === "accepted" ? "Accepted" : "Rejected"} reference ${id}`);
  }
  h.validation = null; S.save(h); json(res, 200, view(h));
});
route("POST", "/api/hypotheses/:id/validate", async (req, res, p, user) => {
  const h = hyp(p.id), b = await readBody(req);
  need(h.model, 409, "derive the model first");
  let v; try { v = Rep.validate(h, b.sweep); } catch (e) { throw new HttpError(409, e.message); }
  h.validation = v; S.save(h);
  S.audit("solver", h.id, `Validated: ${v.verdict}`, `${v.points.length} runs, threshold ${v.threshold}, ${v.references.map(r => `${r.reference} ${r.pass ? "pass" : "fail"}`).join(", ") || "no references"}`);
  json(res, 200, v);
});

// 6 · Verdict & report
route("GET", "/api/hypotheses/:id/report", (req, res, p) => {
  const h = hyp(p.id); need(h.validation, 409, "run the validation first");
  json(res, 200, { hypothesis: h.text, verdict: h.validation.verdict, reason: h.validation.reason, threshold: h.validation.threshold, worst: h.validation.worst, revisions: h.validation.revisions, revision: h.revision, references: h.validation.references.map(r => ({ reference: r.reference, trust: r.trust, counts: r.counts, pass: r.pass, rule: r.rule })), edits: h.edits, eqEdits: h.eqEdits, seal: Rep.sealOf(Rep.bundle(h)) });
});
route("POST", "/api/hypotheses/:id/revise", async (req, res, p, user) => {
  const h = hyp(p.id), b = await readBody(req);
  if (b.kind === null || b.kind === "original") { h.revision = null; S.audit(user, h.id, "Back to the original claim"); }
  else {
    const r = ((h.validation && h.validation.revisions) || []).find(x => x.kind === b.kind);
    need(r, 400, `no ${b.kind} revision is available`);
    h.revision = { kind: r.kind, text: r.text, sweep: r.sweep, values: r.values };
    S.audit(user, h.id, "Retested a revised claim", r.text);
  }
  h.validation = Rep.validate(h); S.save(h); json(res, 200, h.validation);
});
route("POST", "/api/hypotheses/:id/seal", (req, res, p, user) => {
  const h = hyp(p.id); need(h.validation, 409, "run the validation first");
  const b = Rep.bundle(h), seal = { sha256: Rep.sealOf(b), at: new Date().toISOString(), by: user, verdict: h.validation.verdict };
  h.sealed.push(seal); S.save(h); S.audit(user, h.id, "Sealed the run bundle", seal.sha256);
  json(res, 200, { seal, bundle: b });
});

// Evidence
route("GET", "/api/hypotheses/:id/trace", (req, res, p) => { const t = Rep.traceMatrix(hyp(p.id)); need(t, 409, "no model yet"); json(res, 200, t); });
route("GET", "/api/hypotheses/:id/bundle", (req, res, p) => { const b = Rep.bundle(hyp(p.id)); json(res, 200, { seal: Rep.sealOf(b), bundle: b }); });
route("GET", "/api/hypotheses/:id/audit", (req, res, p) => json(res, 200, S.auditLog(hyp(p.id).id)));
route("GET", "/api/audit", (req, res) => json(res, 200, S.auditLog()));
route("GET", "/api/selftests", (req, res) => json(res, 200, { core: CORE.selfTest() }));

// References library
route("GET", "/api/datasets", (req, res) => json(res, 200, { datasets: D.registry().map(d => d.trust === "broken" ? { id: d.id, trust: "broken", errors: d.errors } : D.card(d)) }));
route("GET", "/api/datasets/:id", (req, res, p) => { const d = D.byId(p.id); need(d, 404, `no reference ${p.id}`); json(res, 200, { card: D.card(d), rows: d.rows || null, verification: d.verification || null, sha256: d.sha256 || null, intact: d.intact !== false }); });
route("POST", "/api/datasets", async (req, res, p, user) => {
  const b = await readBody(req);
  need(b.meta && typeof b.csv === "string", 400, "send { meta, csv }");
  const out = D.saveUpload(b.meta, b.csv);
  if (out.errors) throw new HttpError(400, "invalid dataset", { errors: out.errors });
  S.audit(user, null, "Uploaded a dataset", out.dataset.id); json(res, 201, out);
});

// Runs
route("GET", "/api/runs/:id", (req, res, p) => { const r = R.getRun(p.id); need(r, 404, "no such run"); json(res, 200, { ...R.publicRun(r), result: r.result || null }); });
route("GET", "/api/runs/:id/events", (req, res, p) => { const r = R.getRun(p.id); need(r, 404, "no such run"); R.subscribe(r, req, res); });
route("POST", "/api/runs/:id/stop", (req, res, p) => { const r = R.getRun(p.id); need(r, 404, "no such run"); if (r.abort) r.abort.abort(); json(res, 200, R.publicRun(r)); });

/* ---------- the server ---------- */
export function createServer() {
  S.init();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), pathname = decodeURIComponent(url.pathname);
    try {
      if (req.method === "GET" && (pathname === "/login" || pathname === "/login.html")) return file(res, path.join(CONFIG.publicDir, "login.html"), "text/html; charset=utf-8");
      const user = A.userOf(req);
      if (req.method === "GET" && !pathname.startsWith("/api/")) {
        if (!user) { res.writeHead(302, { location: "/login" }); return res.end(); }
        if (pathname === "/" || pathname === "/index.html" || pathname === "/demo" || pathname === "/demo/") return file(res, CONFIG.indexHtml, "text/html; charset=utf-8");
        return json(res, 404, { error: "not found" });
      }
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = pathname.match(r.re); if (!m) continue;
        if (!r.public && !user) throw new HttpError(401, "sign in first");
        return await r.handler(req, res, m.groups || {}, user);
      }
      throw new HttpError(404, `no route ${req.method} ${pathname}`);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) json(res, status, Object.assign({ error: e.message }, e.extra || {}));
      else res.end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createServer();
  server.listen(CONFIG.port, CONFIG.host, () => {
    const tests = CORE.selfTest();
    console.log(`Prelab server on http://${CONFIG.host}:${CONFIG.port}/`);
    console.log(`  sign-in: ${A.authConfigured() ? "account " + CONFIG.username : "NOT CONFIGURED (set PRELAB_USERNAME and PRELAB_PASSWORD in .env)"}`);
    console.log(`  AI: ${llmMode()}${llmConfigured() ? " · " + CONFIG.llm.model : " (no provider yet: the recorded pendulum example runs)"}`);
    console.log(`  CORE self-tests: ${tests.filter(t => t.ok).length}/${tests.length} · references: ${D.registry().map(d => `${d.id} (${d.trust})`).join(", ")}`);
  });
}
