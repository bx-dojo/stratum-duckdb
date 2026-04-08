// build.mjs — builds two bundles from src/index.js
//   dist/stratum-duckdb.umd.js   IIFE global StratumDuckDB  (for <script> tags)
//   dist/stratum-duckdb.esm.js   ES module                  (for import / bundlers)
//
// Run:  node build.mjs
//       node build.mjs --watch

import esbuild from 'esbuild';
import { readFileSync } from 'fs';

const pkg   = JSON.parse(readFileSync('./package.json', 'utf8'));
const watch = process.argv.includes('--watch');
const banner = `/* stratum-duckdb v${pkg.version} | MIT | https://github.com/YOUR_USERNAME/stratum-duckdb */`;

const shared = {
  entryPoints: ['src/index.js'],
  bundle:      true,
  sourcemap:   true,
  banner:      { js: banner },
  // DuckDB is loaded at runtime via script tag / worker — not bundled
  external:    [],
};

async function build() {
  await esbuild.build({
    ...shared,
    format:     'iife',
    globalName: 'StratumDuckDB',
    outfile:    'dist/stratum-duckdb.umd.js',
  });
  await esbuild.build({
    ...shared,
    format:  'esm',
    outfile: 'dist/stratum-duckdb.esm.js',
  });
  console.log('✓  built  dist/stratum-duckdb.umd.js  +  dist/stratum-duckdb.esm.js');
}

if (watch) {
  const ctx = await esbuild.context({
    ...shared,
    format: 'iife', globalName: 'StratumDuckDB',
    outfile: 'dist/stratum-duckdb.umd.js',
  });
  await ctx.watch();
  console.log('Watching…');
} else {
  await build();
}
