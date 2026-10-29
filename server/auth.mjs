// A single account from .env (PRELAB_USERNAME / PRELAB_PASSWORD). No database: sessions are random
// tokens kept in memory, so a restart signs everyone out. Sent as an HttpOnly cookie or a Bearer token.
import crypto from "node:crypto";
import { CONFIG } from "./config.mjs";

const sessions = new Map(); // token → { user, expires }
const COOKIE = "prelab_session";

const sha = s => crypto.createHash("sha256").update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b)); // equal length by hashing, constant time

export const authConfigured = () => !!(CONFIG.username && CONFIG.password);

export function login(username, password) {
  if (!authConfigured()) return null;
  const okUser = same(username || "", CONFIG.username), okPass = same(password || "", CONFIG.password);
  if (!(okUser && okPass)) return null;
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { user: CONFIG.username, expires: Date.now() + CONFIG.sessionHours * 3600e3 });
  return token;
}
export function logout(token) { sessions.delete(token); }

export function tokenOf(req) {
  const h = req.headers.authorization || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  const c = (req.headers.cookie || "").split(/;\s*/).find(x => x.startsWith(COOKIE + "="));
  return c ? decodeURIComponent(c.slice(COOKIE.length + 1)) : "";
}
export function userOf(req) {
  const t = tokenOf(req), s = t && sessions.get(t);
  if (!s) return null;
  if (s.expires < Date.now()) { sessions.delete(t); return null; }
  return s.user;
}
export const sessionCookie = token => `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.round(CONFIG.sessionHours * 3600)}`;
export const clearCookie = () => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
