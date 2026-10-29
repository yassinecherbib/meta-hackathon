// Settings from the environment and .env (no dependencies). Existing environment variables win.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
loadEnv(path.join(ROOT, ".env"));

const env = (k, d = "") => (process.env[k] ?? d).trim();

export const CONFIG = {
  port: Number(env("PORT", "8787")),
  host: env("HOST", "127.0.0.1"),
  username: env("PRELAB_USERNAME"),
  password: env("PRELAB_PASSWORD"),
  sessionHours: Number(env("PRELAB_SESSION_HOURS", "12")),
  llm: {
    mode: env("LLM_MODE", "auto"), // auto | live | recorded
    baseUrl: env("LLM_BASE_URL").replace(/\/+$/, ""),
    apiKey: env("LLM_API_KEY"),
    model: env("LLM_MODEL"),
    temperature: Number(env("LLM_TEMPERATURE", "0.2")),
    timeoutMs: Number(env("LLM_TIMEOUT_MS", "120000")),
    maxTurns: Number(env("LLM_MAX_TURNS", "24")),
    maxRepairs: Number(env("LLM_MAX_REPAIRS", "3"))
  },
  dataDir: path.resolve(ROOT, env("PRELAB_DATA_DIR", "data")),
  datasetsDir: path.resolve(ROOT, env("PRELAB_DATASETS_DIR", "datasets")),
  indexHtml: path.join(ROOT, "index.html"),
  publicDir: path.join(ROOT, "server", "public")
};

export const llmConfigured = () => !!(CONFIG.llm.baseUrl && CONFIG.llm.apiKey && CONFIG.llm.model);
// "auto" runs the recorded example until a provider is configured
export const llmMode = () => CONFIG.llm.mode === "auto" ? (llmConfigured() ? "live" : "recorded") : CONFIG.llm.mode;
