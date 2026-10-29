// Adds a reference to the curated library (datasets/<id>/). This is the only way into the library:
// it validates the metadata and units, pins the CSV's SHA-256, runs an analytic reference's spot
// checks, and records who curated it. Trust "curated" also needs a citation.
//
//   node server/tools/dataset-add.mjs --meta meta.json [--csv data.csv] [--curator "Name"] [--force]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CONFIG } from "../config.mjs";
import { validateMeta, verifyAnalytic } from "../datasets.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => { if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]); return acc; }, []));
const fail = msg => { console.error("✕ " + msg); process.exit(1); };
if (!args.meta) fail("usage: --meta meta.json [--csv data.csv] [--curator \"Name\"] [--force]");

const meta = JSON.parse(fs.readFileSync(args.meta, "utf8"));
const csv = args.csv ? fs.readFileSync(args.csv) : null;
if (meta.kind === "table" && !csv) fail("a table needs --csv");
meta.provenance = meta.provenance || {};
if (csv) meta.provenance.sha256 = crypto.createHash("sha256").update(csv).digest("hex");
if (args.curator) { meta.provenance.curator = args.curator; meta.provenance.curated_on = new Date().toISOString().slice(0, 10); }
if (meta.trust === "curated" && !(meta.provenance.citation && meta.provenance.curator)) fail("trust \"curated\" needs provenance.citation and --curator");

const errs = validateMeta(meta, csv && csv.toString("utf8"));
if (errs.length) fail("invalid metadata:\n  " + errs.join("\n  "));
if (meta.kind === "analytic") {
  const v = verifyAnalytic(meta);
  v.checks.forEach(c => console.log(`${c.ok ? "✓" : "✕"} ${JSON.stringify(c.inputs)} → ${c.got} (expected ${c.expect}, rel ${c.rel.toExponential(1)})`));
  if (!v.ok) fail("the expression does not reproduce its published spot checks");
}

const dir = path.join(CONFIG.datasetsDir, meta.id);
if (fs.existsSync(dir) && !args.force) fail(`${dir} exists (use --force to replace)`);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
if (csv) fs.writeFileSync(path.join(dir, "data.csv"), csv);
console.log(`✓ ${meta.id} added (${meta.kind}, trust ${meta.trust || "unverified"})${meta.provenance.sha256 ? " · sha256 " + meta.provenance.sha256.slice(0, 16) + "…" : ""}`);
