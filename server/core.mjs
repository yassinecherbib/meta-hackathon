// CORE (parser, solver, guards, recorded example) is read straight out of index.html, between its
// CORE-START / CORE-END markers, so the server and the page compute with the same code.
// index.html is only read here, never written.
import fs from "node:fs";
import { CONFIG } from "./config.mjs";

function loadCore(file) {
  const src = fs.readFileSync(file, "utf8");
  const a = src.indexOf("/*CORE-START*/"), b = src.indexOf("/*CORE-END*/");
  if (a < 0 || b < 0) throw new Error(`CORE markers not found in ${file}`);
  return new Function(src.slice(a, b) + ";return CORE")();
}

export const CORE = loadCore(CONFIG.indexHtml);
