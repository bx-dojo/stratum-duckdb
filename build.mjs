// build.mjs — builds two bundles from src/index.js
//   dist/stratum-duckdb.umd.js   IIFE global StratumDuckDB  (for legacy <script> tags)
//   dist/stratum-duckdb.esm.js   ES module with export default (for import() and bundlers)
//
// Run:  node build.mjs

import { readFileSync, writeFileSync } from 'fs';

const pkg    = JSON.parse(readFileSync('./package.json', 'utf8'));
const src    = readFileSync('./src/index.js', 'utf8');
const banner = `/* stratum-duckdb v${pkg.version} | MIT | https://github.com/stratum-toolkit/stratum-duckdb */`;

// ── Shared: strip ES module export keywords from declarations ─────────────
// Removes "export" prefix from function/class/const/let/var so the code
// runs in both IIFE and ESM contexts without syntax errors.
const coreNoExportKeywords = src
  .replace(/^export\s+(async\s+function|function|class|const|let|var)\s+/mg, '$1 ');

// ── ESM build ─────────────────────────────────────────────────────────────
// Keep the source mostly intact: just strip the export-keyword prefixes
// so declarations stay hoisted, then ensure named + default exports exist
// at the end of the file.
// We strip any existing export{} block and export default line first to
// avoid duplicates, then re-add them cleanly.
const esmCore = coreNoExportKeywords
  .replace(/^export\s*\{[^}]*\};\s*$/m, '')     // remove: export { open, Database };
  .replace(/^export\s+default\s+\w+;\s*$/m, ''); // remove: export default StratumDuckDB;

const esm = `${banner}
${esmCore}
export { open, Database };
export default StratumDuckDB;
`;

// ── UMD/IIFE build ────────────────────────────────────────────────────────
// Wraps everything in an IIFE that sets window.StratumDuckDB.
// All export statements must be removed.
const umdCore = coreNoExportKeywords
  .replace(/^export\s*\{[^}]*\};\s*$/m, '')
  .replace(/^export\s+default\s+\w+;\s*$/m, '');

const umd = `${banner}
(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined'
    ? module.exports = factory()
    : (global = typeof globalThis !== 'undefined' ? globalThis : global || self,
       global.StratumDuckDB = factory());
})(this, function () {
  'use strict';
${umdCore}
  return StratumDuckDB;
});
`;

writeFileSync('dist/stratum-duckdb.esm.js', esm);
writeFileSync('dist/stratum-duckdb.umd.js', umd);

const esmSize = Buffer.byteLength(esm);
const umdSize = Buffer.byteLength(umd);
console.log(`✓  dist/stratum-duckdb.esm.js  ${esmSize.toLocaleString()} bytes`);
console.log(`✓  dist/stratum-duckdb.umd.js  ${umdSize.toLocaleString()} bytes`);

// ── Verify exports are present ────────────────────────────────────────────
if (!esm.includes('export default StratumDuckDB')) {
  console.error('ERROR: export default missing from ESM build!');
  process.exit(1);
}
if (umd.includes('export ')) {
  console.error('ERROR: export statement found in UMD build!');
  process.exit(1);
}
console.log('✓  export checks passed');
