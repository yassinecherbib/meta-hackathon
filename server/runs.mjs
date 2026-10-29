// A run is one AI stage working on one hypothesis. Its events are an append-only log with a sequence
// number, streamed to the page by Server-Sent Events and resumable with Last-Event-ID (or ?after=).
import crypto from "node:crypto";

const runs = new Map();
const KEEP_MS = 6 * 3600e3;

export function createRun(hypothesis, stage) {
  const run = { id: "R-" + crypto.randomBytes(5).toString("hex"), hypothesis, stage, status: "running", started: new Date().toISOString(), events: [], subscribers: new Set(), stopped: false, result: null, error: null };
  runs.set(run.id, run);
  for (const [id, r] of runs) if (r.status !== "running" && Date.now() - Date.parse(r.started) > KEEP_MS) runs.delete(id);
  return run;
}
export const getRun = id => runs.get(id);

export function emit(run, type, data = {}) {
  const ev = { seq: run.events.length + 1, t: Date.now(), type, data };
  run.events.push(ev);
  for (const res of run.subscribers) send(res, ev);
  return ev;
}
export function finish(run, status, payload = {}) {
  run.status = status; Object.assign(run, payload);
  emit(run, status === "done" ? "done" : status === "stopped" ? "stopped" : "error", status === "error" ? { message: run.error } : { result: summary(run.result) });
  for (const res of run.subscribers) res.end();
  run.subscribers.clear();
}
const summary = r => r && typeof r === "object" ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? `${v.length} items` : v && typeof v === "object" ? "{…}" : v])) : r;

function send(res, ev) { res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`); }

export function subscribe(run, req, res) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  const after = Number(req.headers["last-event-id"] || new URL(req.url, "http://x").searchParams.get("after") || 0);
  run.events.filter(e => e.seq > after).forEach(e => send(res, e));
  if (run.status !== "running") { res.end(); return; }
  run.subscribers.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => { clearInterval(ping); run.subscribers.delete(res); });
}
export const publicRun = r => ({ id: r.id, hypothesis: r.hypothesis, stage: r.stage, status: r.status, started: r.started, events: r.events.length, error: r.error });
