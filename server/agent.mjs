// The tool-calling loop shared by every AI stage. The model works only through tools; a "final" tool
// (submit_…) is accepted only when its guards pass, otherwise the guard report goes back to the model
// as the tool result and it repairs its answer (at most maxRepairs times). Every turn is emitted to the
// run log, so the scientist sees the attempts, not just the final answer.
import { CONFIG } from "./config.mjs";

export class AgentError extends Error {}

// Tolerant JSON: models sometimes wrap arguments in code fences or add trailing text.
export function parseArgs(raw) {
  if (raw && typeof raw === "object") return raw;
  const s = String(raw || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try { return JSON.parse(s || "{}"); } catch { /* try the outermost object */ }
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error("arguments are not valid JSON");
}

// tools: { name: { description, parameters, final?, handler(args) → { ok, result?, errors?, summary? } } }
export async function runAgent({ llm, messages, tools, emit, signal, maxTurns = CONFIG.llm.maxTurns, maxRepairs = CONFIG.llm.maxRepairs }) {
  const defs = Object.entries(tools).map(([name, t]) => ({ type: "function", function: { name, description: t.description, parameters: t.parameters } }));
  let repairs = 0, nudges = 0;
  for (let turn = 1; turn <= maxTurns; turn++) {
    if (signal && signal.aborted) throw new AgentError("stopped");
    emit("turn", { turn });
    const resp = await llm.chat({ messages, tools: defs, signal, onDelta: text => emit("token", { text }) });
    messages.push({ role: "assistant", content: resp.content || (resp.tool_calls.length ? null : ""), ...(resp.tool_calls.length ? { tool_calls: resp.tool_calls.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) } : {}) });
    if (!resp.tool_calls.length) {
      if (++nudges > 2) throw new AgentError("the model stopped without calling a tool");
      messages.push({ role: "user", content: `Continue by calling one of the tools: ${Object.keys(tools).join(", ")}.` });
      continue;
    }
    for (const c of resp.tool_calls) {
      const tool = tools[c.name];
      let out;
      if (!tool) out = { ok: false, errors: [`unknown tool “${c.name}”; use one of ${Object.keys(tools).join(", ")}`] };
      else {
        let args;
        try { args = parseArgs(c.arguments); } catch (e) { out = { ok: false, errors: [e.message] }; }
        if (!out) { try { out = await tool.handler(args); } catch (e) { out = { ok: false, errors: [e.message] }; } }
      }
      emit("tool", { name: c.name, ok: out.ok, summary: out.summary || (out.errors ? out.errors.slice(0, 5).join("; ") : "") });
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out.result !== undefined ? { ok: out.ok, ...out.result } : { ok: out.ok, errors: out.errors }) });
      if (tool && tool.final) {
        if (out.ok) return { value: out.value, turns: turn, repairs };
        repairs++;
        emit("repair", { attempt: repairs, errors: out.errors || [] });
        if (repairs > maxRepairs) throw new AgentError(`gave up after ${maxRepairs} repairs: ${(out.errors || []).slice(0, 3).join("; ")}`);
      }
    }
  }
  throw new AgentError(`no accepted answer after ${maxTurns} turns`);
}
