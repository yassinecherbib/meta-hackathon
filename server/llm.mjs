// Two providers behind one interface, chat({ messages, tools, onDelta, signal }) → { content, tool_calls }:
//   live      any OpenAI-compatible /chat/completions endpoint with tool calls and streaming
//             (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL in .env; left blank until a key is chosen)
//   recorded  replays the pendulum example's tool calls, so every stage runs end to end without a key
import { CONFIG, llmMode, llmConfigured } from "./config.mjs";
import * as F from "./fixtures/pendulum.mjs";

const BUSY = new Set([429, 502, 503, 504]); // the gateway is overloaded or rate-limits: wait, then retry
const BACKOFF_S = [2, 4, 8, 16, 30];
const sleep = ms => new Promise(r => setTimeout(r, ms));
export class LLMError extends Error {}

export function createLLM(stage) {
  const mode = llmMode();
  if (mode === "recorded") return { mode, chat: recorded(stage) };
  if (!llmConfigured()) throw new LLMError("No AI provider configured: set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL in .env (or LLM_MODE=recorded).");
  return { mode, chat: live };
}

/* ---------- live: OpenAI-compatible, streamed ---------- */
async function live({ messages, tools, onDelta, signal }) {
  const { baseUrl, apiKey, model, temperature, timeoutMs } = CONFIG.llm;
  const body = { model, messages, temperature, stream: true };
  if (tools && tools.length) { body.tools = tools; body.tool_choice = "auto"; }
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onStop = () => ctl.abort();
    if (signal) signal.addEventListener("abort", onStop, { once: true });
    try {
      const res = await fetch(baseUrl + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal: ctl.signal });
      if (BUSY.has(res.status) && attempt < BACKOFF_S.length) { await res.body?.cancel(); await sleep(BACKOFF_S[attempt] * 1000); continue; }
      if (!res.ok) throw new LLMError(`AI provider answered HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return await readResponse(res, onDelta);
    } catch (e) {
      if (signal && signal.aborted) throw new LLMError("stopped");
      if (e instanceof LLMError) throw e;
      if (attempt < BACKOFF_S.length) { await sleep(BACKOFF_S[attempt] * 1000); continue; }
      throw new LLMError(`AI provider unreachable: ${e.message}`);
    } finally { clearTimeout(timer); if (signal) signal.removeEventListener("abort", onStop); }
  }
}
// Reads either a streamed (text/event-stream) or a plain JSON completion; tool-call arguments arrive in pieces.
export async function readResponse(res, onDelta) {
  if (!(res.headers.get("content-type") || "").includes("text/event-stream")) {
    const j = await res.json(), m = (j.choices && j.choices[0] && j.choices[0].message) || {};
    if (m.content && onDelta) onDelta(m.content);
    return { content: m.content || "", tool_calls: (m.tool_calls || []).map((t, i) => ({ id: t.id || `call_${i}`, name: t.function.name, arguments: t.function.arguments || "" })) };
  }
  const dec = new TextDecoder(), calls = [];
  let buf = "", content = "";
  const line = l => {
    if (!l.startsWith("data:")) return;
    const data = l.slice(5).trim(); if (!data || data === "[DONE]") return;
    let j; try { j = JSON.parse(data); } catch { return; }
    const d = j.choices && j.choices[0] && j.choices[0].delta; if (!d) return;
    if (d.content) { content += d.content; if (onDelta) onDelta(d.content); }
    for (const tc of d.tool_calls || []) {
      const k = tc.index != null ? tc.index : calls.length, c = calls[k] = calls[k] || { id: "", name: "", arguments: "" };
      if (tc.id) c.id = tc.id;
      if (tc.function && tc.function.name && !c.name) c.name = tc.function.name;
      if (tc.function && tc.function.arguments) c.arguments += tc.function.arguments;
    }
  };
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i; while ((i = buf.indexOf("\n")) >= 0) { line(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
  }
  line(buf.trim());
  return { content, tool_calls: calls.filter(Boolean).map((c, i) => Object.assign(c, { id: c.id || `call_${i}` })) };
}

/* ---------- recorded: the pendulum example, as tool calls ---------- */
const call = (name, args) => ({ id: "rec_" + Math.random().toString(36).slice(2, 10), name, arguments: JSON.stringify(args) });
const SCRIPTS = {
  extract: () => [{ content: "Reading the claim, the variables and the assumptions, including the ones not written down.", tool_calls: [call("submit_extraction", { extraction: F.EXTRACTION })] }],
  model: () => [
    ...F.REASONING.steps.map(s => ({ content: "", tool_calls: [call("think", { step: s })] })),
    { content: "Checking units and symbols before submitting.", tool_calls: [call("check_model", { model: F.MODEL, scene: F.SCENE })] },
    { content: "Sanity check at the edge of the claimed domain.", tool_calls: [call("simulate", { model: F.MODEL, at: F.MODEL.sweep.to })] },
    { content: "", tool_calls: [call("submit_model", { model: F.MODEL, scene: F.SCENE })] }
  ],
  references: () => [{ content: "Both shortlisted references measure the period against the release amplitude.", tool_calls: [call("submit_bindings", { bindings: F.BINDINGS, rejected: [] })] }]
};
function recorded(stage) {
  return async ({ messages, onDelta }) => {
    await sleep(60);
    if (stage === "chat") {
      const q = String([...messages].reverse().find(m => m.role === "user").content).toLowerCase();
      const hit = F.CHAT.find(c => q.includes(c.q.toLowerCase())) || F.CHAT.find(c => c.keys.some(k => q.includes(k)));
      const text = hit ? hit.a : "In recorded mode I can answer the suggested questions about the pendulum model. With an AI provider configured, I answer any question with the extraction, the reasoning and the results as context.";
      for (let i = 0; i < text.length; i += 24) { if (onDelta) onDelta(text.slice(i, i + 24)); await sleep(5); }
      return { content: text, tool_calls: [] };
    }
    const turn = messages.filter(m => m.role === "assistant").length, script = SCRIPTS[stage]();
    const step = script[Math.min(turn, script.length - 1)];
    if (step.content && onDelta) onDelta(step.content);
    return { content: step.content, tool_calls: step.tool_calls.map(c => Object.assign({}, c, { id: c.id + "_" + turn })) };
  };
}
