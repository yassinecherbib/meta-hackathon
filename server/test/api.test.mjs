// The whole pipeline through HTTP, as a client would use it: sign-in, the six phases, the Evidence
// views and the event stream. Runs on the recorded provider (no AI key needed) and a temporary data dir.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

Object.assign(process.env, { PRELAB_USERNAME: "tester", PRELAB_PASSWORD: "test-pass", LLM_MODE: "recorded", PRELAB_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "prelab-api-")) });
const { createServer } = await import("../server.mjs");
const { CONFIG } = await import("../config.mjs");
const F = await import("../fixtures/pendulum.mjs");

const server = createServer();
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

let cookie = "";
async function api(method, url, body, headers = {}) {
  const r = await fetch(base + url, { method, redirect: "manual", headers: Object.assign({ "content-type": "application/json", cookie }, headers), body: body ? JSON.stringify(body) : undefined });
  const type = r.headers.get("content-type") || "";
  return { status: r.status, headers: r.headers, body: type.includes("json") ? await r.json() : await r.text() };
}
async function waitRun(id) {
  for (let i = 0; i < 300; i++) { const r = await api("GET", `/api/runs/${id}`); if (r.body.status !== "running") return r.body; await new Promise(x => setTimeout(x, 50)); }
  throw new Error("run did not finish");
}

test("sign-in: wrong password refused, pages and API need a session", async () => {
  assert.equal((await api("GET", "/api/status")).status, 401);
  const page = await api("GET", "/");
  assert.equal(page.status, 302); assert.equal(page.headers.get("location"), "/login");
  assert.equal((await api("GET", "/login")).status, 200);
  assert.equal((await api("POST", "/api/login", { username: "tester", password: "nope" })).status, 401);
  const ok = await api("POST", "/api/login", { username: "tester", password: "test-pass" });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^prelab_session=/);
  assert.equal((await api("GET", "/api/me")).body.user, "tester");
});

test("the page is served exactly as index.html, untouched", async () => {
  const r = await api("GET", "/");
  assert.equal(r.status, 200);
  assert.equal(r.body, fs.readFileSync(CONFIG.indexHtml, "utf8"));
});

test("the API describes the same six phases and evidence as the page", async () => {
  const p = (await api("GET", "/api/pipeline")).body;
  assert.deepEqual(p.phases.map(x => x.title), ["Hypothesis", "Variables & assumptions", "Equations & reasoning", "Simulation", "Validation", "Verdict & report"]);
  assert.deepEqual(p.evidence.map(x => x.title), ["Trace matrix", "Run bundle (JSON)", "Audit trail", "Solver self-tests"]);
  const s = (await api("GET", "/api/status")).body;
  assert.equal(s.ai.mode, "recorded"); assert.equal(s.core.selftests, "19/19");
});

test("the whole pipeline, phase by phase", async () => {
  // 1 · Hypothesis
  assert.equal((await api("POST", "/api/hypotheses", { text: "too short" })).status, 400);
  const h = (await api("POST", "/api/hypotheses", { text: F.HYPOTHESIS })).body, id = h.id;
  assert.equal(h.status.phases[0].done, true);
  assert.equal((await api("POST", `/api/hypotheses/${id}/model`)).status, 409, "phase 3 needs an approved extraction");

  // 2 · Variables & assumptions, streamed
  const ex = await api("POST", `/api/hypotheses/${id}/extract`);
  assert.equal(ex.status, 202);
  const events = await (await fetch(base + ex.body.events, { headers: { cookie } })).text();
  assert.match(events, /event: start/); assert.match(events, /event: tool/); assert.match(events, /event: json/); assert.match(events, /event: done/);
  assert.equal((await waitRun(ex.body.run.id)).status, "done");
  let v = (await api("PATCH", `/api/hypotheses/${id}/extraction`, { values: { L: 0.994, m: 0.5 }, reasons: { L: "measured" }, approve: true })).body;
  assert.equal(v.approved, true);
  assert.equal(v.extraction.variables.find(x => x.symbol === "L").edited.from, 1);
  assert.equal((await api("PATCH", `/api/hypotheses/${id}/extraction`, { values: { L: "long" } })).status, 400);

  // 3 · Equations & reasoning, then the chat
  const md = await api("POST", `/api/hypotheses/${id}/model`);
  assert.equal((await waitRun(md.body.run.id)).status, "done");
  v = (await api("GET", `/api/hypotheses/${id}`)).body;
  assert.equal(v.reasoning.steps.length, 8); assert.equal(v.model.equations.length, 8); assert.equal(v.scene.objects.length, 10);
  const g = (await api("GET", `/api/hypotheses/${id}/guards`)).body.guards;
  assert.deepEqual(g.map(x => [x.id, x.ok]), [["G1", true], ["G2", true], ["G3", true], ["G4", true], ["G5", true], ["G6", true], ["G7", true]]);
  const ch = await api("POST", `/api/hypotheses/${id}/chat`, { question: "Why not use the small-angle formula in the simulation?" });
  assert.equal((await waitRun(ch.body.run.id)).status, "done");
  assert.match((await api("GET", `/api/hypotheses/${id}`)).body.chat.at(-1).text, /\[S5\]/);

  // an edited equation is re-checked by the guards, and the AI version can be restored
  const bad = (await api("PATCH", `/api/hypotheses/${id}/model`, { equations: { E2: "-(g/L)*sin(theta) - b*omega" } })).body;
  assert.equal(bad.guards.find(x => x.id === "G2").ok, false);
  assert.equal((await api("POST", `/api/hypotheses/${id}/simulate`)).status, 409, "the solver refuses a model that fails a guard");
  await api("PATCH", `/api/hypotheses/${id}/model`, { equations: { E2: null } });

  // 4 · Simulation, with the scene evaluated by code
  const sim = (await api("POST", `/api/hypotheses/${id}/simulate`)).body;
  assert.ok(Math.abs(sim.measured.T - 2.1468) < 1e-3, String(sim.measured.T));
  assert.equal(sim.claim.holds, false);
  assert.equal(sim.scene.objects[0].length, 10);
  const bob0 = sim.scene.objects[0].find(o => o.id === "bob");
  assert.ok(Math.abs(bob0.at[0] - 0.994 * Math.sin(Math.PI / 3)) < 1e-9, "the bob starts at θ₀ = 60°");

  // 5 · Validation: candidates (code), bindings (AI) checked by G8 (code), sweep and comparison (code)
  const cand = (await api("GET", `/api/hypotheses/${id}/references/candidates`)).body;
  assert.equal(cand.candidates.length, 2);
  const rf = await api("POST", `/api/hypotheses/${id}/references`);
  assert.equal((await waitRun(rf.body.run.id)).status, "done");
  const val = (await api("POST", `/api/hypotheses/${id}/validate`)).body;
  assert.equal(val.verdict, "rejected");
  assert.ok(Math.abs(val.threshold - 22.81) < 0.01, String(val.threshold));
  const r1 = val.references.find(r => r.reference === "R1-pendulum-exact"), d1 = val.references.find(r => r.reference === "D1-pendulum-bench");
  assert.ok(r1.pass && r1.counts); assert.ok(d1.pass && !d1.counts);

  // without a trusted reference the verdict cannot be more than inconclusive
  await api("PATCH", `/api/hypotheses/${id}/references`, { decisions: { "R1-pendulum-exact": "rejected" } });
  const noTrust = (await api("POST", `/api/hypotheses/${id}/validate`)).body;
  assert.equal(noTrust.verdict, "inconclusive"); assert.match(noTrust.reason, /no trusted reference/);
  await api("PATCH", `/api/hypotheses/${id}/references`, { decisions: { "R1-pendulum-exact": "accepted" } });
  await api("POST", `/api/hypotheses/${id}/validate`);

  // 6 · Verdict & report: revised claims retested, then sealed
  const rep = (await api("GET", `/api/hypotheses/${id}/report`)).body;
  assert.deepEqual(rep.revisions.map(r => r.kind), ["domain", "tolerance"]);
  assert.equal((await api("POST", `/api/hypotheses/${id}/revise`, { kind: "domain" })).body.verdict, "supported");
  assert.equal((await api("POST", `/api/hypotheses/${id}/revise`, { kind: null })).body.verdict, "rejected");
  const seal = (await api("POST", `/api/hypotheses/${id}/seal`)).body;
  assert.match(seal.seal.sha256, /^[0-9a-f]{64}$/);

  // Evidence
  const tr = (await api("GET", `/api/hypotheses/${id}/trace`)).body;
  assert.deepEqual(tr.rows.find(r => r.symbol === "L").equations, ["E2", "E5", "E6", "E7"]);
  assert.ok(tr.rows.find(r => r.symbol === "L").references.includes("D1-pendulum-bench"));
  const bundle = (await api("GET", `/api/hypotheses/${id}/bundle`)).body;
  assert.equal(bundle.bundle.schema, "prelab.run/0.2"); assert.equal(bundle.bundle.validation.verdict, "rejected");
  const audit = (await api("GET", `/api/hypotheses/${id}/audit`)).body;
  assert.equal(audit.intact, true); assert.ok(audit.entries.length >= 15);
  const st = (await api("GET", `/api/hypotheses/${id}`)).body.status;
  assert.ok(st.phases.every(p => p.done), JSON.stringify(st.phases));
});

test("recorded mode refuses a hypothesis it has no recording for", async () => {
  const h = (await api("POST", "/api/hypotheses", { text: "A ball dropped from 10 m lands in under 1.5 s if air drag is ignored." })).body;
  const r = await api("POST", `/api/hypotheses/${h.id}/extract`);
  const run = await waitRun(r.body.run.id);
  assert.equal(run.status, "error"); assert.match(run.error, /Recorded mode only knows the pendulum/);
});
