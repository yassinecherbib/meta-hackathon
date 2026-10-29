// The tool-calling loop (repairs, tolerant arguments) and the OpenAI-compatible client against a local
// mock provider (streamed tool calls, auth header, retry on 429).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { runAgent, parseArgs } from "../agent.mjs";
import { readResponse, createLLM } from "../llm.mjs";
import { CONFIG } from "../config.mjs";
import { checkExtraction } from "../stages.mjs";
import * as F from "../fixtures/pendulum.mjs";

const clone = o => JSON.parse(JSON.stringify(o));

test("parseArgs tolerates code fences and trailing text", () => {
  assert.deepEqual(parseArgs('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseArgs('Here you go: {"a":2} hope it helps'), { a: 2 });
  assert.throws(() => parseArgs("not json"));
});

test("a failed guard goes back to the model, which repairs its answer", async () => {
  const bad = clone(F.EXTRACTION); bad.claim.quote = "stays inside one percent of 2π√(L/g)"; // paraphrased
  const answers = [bad, F.EXTRACTION];
  let turn = 0;
  const llm = { chat: async ({ messages }) => {
    if (turn === 1) assert.match(messages.at(-1).content, /not word for word/, "the guard report reached the model");
    return { content: "", tool_calls: [{ id: "c" + turn, name: "submit_extraction", arguments: JSON.stringify({ extraction: answers[turn++] }) }] };
  } };
  const events = [];
  const out = await runAgent({ llm, messages: [], emit: (t, d) => events.push([t, d]), tools: {
    submit_extraction: { final: true, description: "", parameters: {}, handler: ({ extraction }) => { const e = checkExtraction(extraction, F.HYPOTHESIS); return e.length ? { ok: false, errors: e } : { ok: true, value: extraction }; } }
  } });
  assert.equal(out.repairs, 1);
  assert.equal(out.value.claim.quote, F.EXTRACTION.claim.quote);
  assert.ok(events.some(([t]) => t === "repair"));
});

test("the loop gives up after the repair budget", async () => {
  const llm = { chat: async () => ({ content: "", tool_calls: [{ id: "x", name: "submit", arguments: "{}" }] }) };
  await assert.rejects(runAgent({ llm, messages: [], emit: () => {}, maxRepairs: 2, tools: { submit: { final: true, description: "", parameters: {}, handler: () => ({ ok: false, errors: ["nope"] }) } } }), /gave up after 2 repairs/);
});

const sse = chunks => new Response(new ReadableStream({ start(c) { chunks.forEach(x => c.enqueue(new TextEncoder().encode(x))); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
const delta = d => `data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`;

test("streamed tool calls are reassembled from argument fragments", async () => {
  const tokens = [];
  const r = await readResponse(sse([
    delta({ content: "Think" }), delta({ content: "ing." }),
    delta({ tool_calls: [{ index: 0, id: "call_1", function: { name: "think", arguments: '{"step":{"ti' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: 'tle":"A","text":"B"}}' } }] }),
    "data: [DONE]\n\n"
  ]), t => tokens.push(t));
  assert.equal(r.content, "Thinking.");
  assert.deepEqual(tokens, ["Think", "ing."]);
  assert.equal(r.tool_calls[0].name, "think");
  assert.deepEqual(JSON.parse(r.tool_calls[0].arguments), { step: { title: "A", text: "B" } });
});

test("live client: talks to an OpenAI-compatible endpoint, sends the key, retries a 429", async () => {
  let calls = 0, auth = "", body = null;
  const server = http.createServer(async (req, res) => {
    calls++; auth = req.headers.authorization;
    let raw = ""; for await (const c of req) raw += c; body = JSON.parse(raw);
    if (calls === 1) { res.writeHead(429); return res.end("busy"); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(delta({ tool_calls: [{ index: 0, id: "k", function: { name: "submit_extraction", arguments: "{}" } }] }) + "data: [DONE]\n\n");
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const saved = { ...CONFIG.llm };
  Object.assign(CONFIG.llm, { mode: "auto", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "test-key", model: "test-model" });
  try {
    const llm = createLLM("extract");
    assert.equal(llm.mode, "live");
    const r = await llm.chat({ messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "submit_extraction", parameters: {} } }] });
    assert.equal(calls, 2, "retried after 429");
    assert.equal(auth, "Bearer test-key");
    assert.equal(body.model, "test-model"); assert.equal(body.stream, true); assert.equal(body.tool_choice, "auto");
    assert.equal(r.tool_calls[0].name, "submit_extraction");
  } finally { Object.assign(CONFIG.llm, saved); server.close(); }
});

test("without a provider the recorded example runs; live mode without a key refuses clearly", () => {
  const saved = { ...CONFIG.llm };
  Object.assign(CONFIG.llm, { mode: "auto", baseUrl: "", apiKey: "", model: "" });
  try {
    assert.equal(createLLM("extract").mode, "recorded");
    CONFIG.llm.mode = "live";
    assert.throws(() => createLLM("extract"), /No AI provider configured/);
  } finally { Object.assign(CONFIG.llm, saved); }
});
