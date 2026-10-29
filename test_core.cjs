// Runs CORE's self-tests in Node: the parser, the unit checker, the solver against the exact
// solution, the guards and SHA-256. Usage: node test_core.cjs
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const core = src.slice(src.indexOf("/*CORE-START*/"), src.indexOf("/*CORE-END*/"));
const CORE = new Function(core + ";return CORE")();
const t0 = Date.now();
const tests = CORE.selfTest();
tests.forEach(t => console.log(`${t.ok ? "✓" : "✕"} ${t.name}${t.detail ? "  ·  " + t.detail : ""}`));
const failed = tests.filter(t => !t.ok).length;
console.log(`\n${tests.length - failed}/${tests.length} passed in ${Date.now() - t0} ms`);
process.exit(failed ? 1 : 0);
