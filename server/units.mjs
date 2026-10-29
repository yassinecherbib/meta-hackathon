// SI units for the general engine. CORE's checker in the page knows only kg·m·s (enough for the
// pendulum); the server needs all seven base dimensions, prefixes and affine units like °C.
// A unit parses to { d: dimension vector [kg, m, s, A, K, mol, cd], f: factor to SI, o: offset to SI }.
import { CORE } from "./core.mjs";

export const BASE = ["kg", "m", "s", "A", "K", "mol", "cd"];
export const DIMLESS = [0, 0, 0, 0, 0, 0, 0];
const vec = o => BASE.map(k => o[k] || 0);
const UNITS = {};
const def = (syms, dims, f = 1, o = 0, prefixable = false) => [].concat(syms).forEach(s => { UNITS[s] = { d: vec(dims), f, o, prefixable }; });

def(["1", "", "rad", "sr"], {});
def(["deg", "°"], {}, Math.PI / 180);
def("%", {}, 0.01);
def("ppm", {}, 1e-6);
def("kg", { kg: 1 });
def("g", { kg: 1 }, 1e-3, 0, true);
def("m", { m: 1 }, 1, 0, true);
def("s", { s: 1 }, 1, 0, true);
def("A", { A: 1 }, 1, 0, true);
def("K", { K: 1 }, 1, 0, true);
def("mol", { mol: 1 }, 1, 0, true);
def("cd", { cd: 1 });
def("min", { s: 1 }, 60); def("h", { s: 1 }, 3600); def("day", { s: 1 }, 86400); def("yr", { s: 1 }, 31557600);
def("Hz", { s: -1 }, 1, 0, true);
def("N", { kg: 1, m: 1, s: -2 }, 1, 0, true);
def("J", { kg: 1, m: 2, s: -2 }, 1, 0, true);
def("W", { kg: 1, m: 2, s: -3 }, 1, 0, true);
def("Pa", { kg: 1, m: -1, s: -2 }, 1, 0, true);
def("bar", { kg: 1, m: -1, s: -2 }, 1e5, 0, true);
def("atm", { kg: 1, m: -1, s: -2 }, 101325);
def("C", { A: 1, s: 1 }, 1, 0, true);
def("V", { kg: 1, m: 2, s: -3, A: -1 }, 1, 0, true);
def(["Ω", "ohm"], { kg: 1, m: 2, s: -3, A: -2 }, 1, 0, true);
def("F", { kg: -1, m: -2, s: 4, A: 2 }, 1, 0, true);
def("H", { kg: 1, m: 2, s: -2, A: -2 }, 1, 0, true);
def("T", { kg: 1, s: -2, A: -1 }, 1, 0, true);
def(["L", "l"], { m: 3 }, 1e-3, 0, true);
def("eV", { kg: 1, m: 2, s: -2 }, 1.602176634e-19, 0, true);
def("cal", { kg: 1, m: 2, s: -2 }, 4.184, 0, true);
def(["°C", "degC"], { K: 1 }, 1, 273.15);
const PREFIX = { G: 1e9, M: 1e6, k: 1e3, h: 1e2, c: 1e-2, m: 1e-3, "µ": 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 };
const SUPER = { "⁻": "-", "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9" };

function lookup(sym) {
  if (UNITS[sym]) return UNITS[sym];
  for (const [p, k] of Object.entries(PREFIX)) if (sym.startsWith(p) && UNITS[sym.slice(p.length)] && UNITS[sym.slice(p.length)].prefixable) { const u = UNITS[sym.slice(p.length)]; return { d: u.d, f: u.f * k, o: 0 }; }
  return null;
}
const cache = new Map();
export function parseUnit(text) {
  const key = String(text == null ? "" : text);
  if (cache.has(key)) return cache.get(key);
  const s = key.trim().replace(/[⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, m => "^" + m.split("").map(c => SUPER[c]).join("")).replace(/\*\*/g, "^");
  if (UNITS[s] && UNITS[s].o) { const u = { d: UNITS[s].d, f: UNITS[s].f, o: UNITS[s].o }; cache.set(key, u); return u; } // affine units only stand alone
  let d = DIMLESS.slice(), f = 1;
  const [num, ...dens] = s.split("/");
  const parts = [[num, 1], ...dens.map(x => [x, -1])];
  for (const [part, sign] of parts) {
    for (const tok of part.split(/[·*.\s]+/).filter(Boolean)) {
      const m = tok.match(/^(.+?)(?:\^?(-?\d+(?:\.\d+)?))?$/);
      if (!m) throw new Error(`Unknown unit “${key}”`);
      let [, sym, exp] = m;
      if (sym === "1") continue;
      const u = lookup(sym) || (exp && lookup(sym + exp) ? (sym = sym + exp, exp = undefined, lookup(sym)) : null);
      if (!u) throw new Error(`Unknown unit “${tok}” in “${key}”`);
      const e = (exp ? Number(exp) : 1) * sign;
      d = d.map((x, i) => x + e * u.d[i]); f *= Math.pow(u.f, e);
    }
  }
  const out = { d, f, o: 0 };
  cache.set(key, out);
  return out;
}
export const knownUnit = t => { try { parseUnit(t); return true; } catch { return false; } };
export const toSI = (x, unit) => { const u = parseUnit(unit); return x * u.f + u.o; };
export const fromSI = (x, unit) => { const u = parseUnit(unit); return (x - u.o) / u.f; };

export const dimEq = (a, b) => !!a && !!b && a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
const dimAdd = (a, b, s = 1) => a.map((x, i) => x + s * b[i]);
const SUP = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", ".": "·" };
export function dimStr(d) {
  if (!d) return "?";
  const parts = BASE.map((u, i) => [u, d[i]]).filter(([, e]) => Math.abs(e) > 1e-9);
  if (!parts.length) return "1";
  return parts.map(([u, e]) => e === 1 ? u : u + String(+e.toFixed(2)).split("").map(c => SUP[c] || c).join("")).join("·");
}

// Dimension of an expression (same rules as CORE.dims, over seven base dimensions).
export function dims(ast, dimOf, errs = []) {
  switch (ast.k) {
    case "num": return DIMLESS;
    case "var": {
      if (ast.n === "pi") return DIMLESS;
      const d = dimOf(ast.n);
      if (!d) { errs.push(`“${ast.n}” is not defined`); return null; }
      return d;
    }
    case "par": case "neg": return dims(ast.a, dimOf, errs);
    case "call": {
      const ds = ast.args.map(a => dims(a, dimOf, errs));
      if (ast.f === "sqrt") return ds[0] && ds[0].map(x => x / 2);
      if (ast.f === "abs") return ds[0];
      ds.forEach(x => { if (x && !dimEq(x, DIMLESS)) errs.push(`${ast.f}( ) needs a dimensionless argument, got ${dimStr(x)}`); });
      return DIMLESS;
    }
    case "bin": {
      const a = dims(ast.a, dimOf, errs), b = dims(ast.b, dimOf, errs);
      if (ast.op === "+" || ast.op === "-") {
        if (a && b && !dimEq(a, b)) { errs.push(`cannot ${ast.op === "+" ? "add" : "subtract"} ${dimStr(a)} and ${dimStr(b)}`); return a; }
        return a || b;
      }
      if (ast.op === "*") return a && b && dimAdd(a, b);
      if (ast.op === "/") return a && b && dimAdd(a, b, -1);
      if (ast.op === "^") {
        if (b && !dimEq(b, DIMLESS)) errs.push(`an exponent must be dimensionless, got ${dimStr(b)}`);
        if (a && dimEq(a, DIMLESS)) return DIMLESS;
        if (CORE.symbols(ast.b).size) { errs.push("a dimensional base needs a constant exponent"); return null; }
        return a && a.map(x => x * CORE.compile(ast.b)({}));
      }
    }
  }
  return null;
}
export const exprDims = (src, dimOf) => { const errs = []; let d = null; try { d = dims(CORE.parse(src), dimOf, errs); } catch (e) { errs.push(e.message); } return { d, errs }; };
