// tests/unit.test.mjs
// Unit tests for stratum-duckdb pure logic.
// Run with:  node --test tests/unit.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const src         = readFileSync('src/index.js', 'utf8');
const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
describe('package.json', () => {

  test('name is stratum-duckdb', () => {
    assert.equal(packageJson.name, 'stratum-duckdb');
  });

  test('version matches semver format', () => {
    assert.match(packageJson.version, /^\d+\.\d+\.\d+$/);
  });

  test('ESM and UMD exports are declared', () => {
    assert.ok(packageJson.exports['.'].import,  'import field missing');
    assert.ok(packageJson.exports['.'].require, 'require field missing');
  });

  test('files array includes dist and src', () => {
    assert.ok(packageJson.files.includes('dist'), 'dist missing');
    assert.ok(packageJson.files.includes('src'),  'src missing');
  });

  test('repository url has git+ prefix', () => {
    assert.ok(
      packageJson.repository.url.startsWith('git+https://'),
      `repository.url should start with git+https://, got: ${packageJson.repository.url}`
    );
  });

  test('license is MIT', () => {
    assert.equal(packageJson.license, 'MIT');
  });

  test('no esbuild devDependency (build.mjs does not use it)', () => {
    assert.ok(
      !packageJson.devDependencies?.esbuild,
      'stale esbuild devDependency found — remove it'
    );
  });

});

// ─────────────────────────────────────────────────────────────────────────────
describe('source file structure', () => {

  test('src/index.js exists and is non-empty', () => {
    assert.ok(src.length > 100);
  });

  test('exports open function', () => {
    assert.ok(src.includes('async function open('));
    assert.ok(src.includes('export { open, Database }'));
    assert.ok(src.includes('export default StratumDuckDB'));
  });

  test('exports Database class', () => {
    assert.ok(src.includes('class Database {'));
  });

  test('Database has required methods', () => {
    for (const method of ['query(', 'registerFile(', 'registerRemote(', 'views(', 'describe(', 'count(', 'close(']) {
      assert.ok(src.includes(method), `Database.${method} missing`);
    }
  });

  test('DUCKDB_VERSION constant is defined', () => {
    assert.ok(src.includes("const DUCKDB_VERSION = '"), 'DUCKDB_VERSION missing');
  });

  test('DUCKDB_VERSION is pinned (not latest)', () => {
    const m = src.match(/const DUCKDB_VERSION = '([^']+)'/);
    assert.ok(m, 'DUCKDB_VERSION not found');
    assert.ok(
      /^\d+\.\d+\.\d+$/.test(m[1]),
      `DUCKDB_VERSION should be a pinned semver, got: ${m[1]}`
    );
  });

  test('CDN URL includes pinned version', () => {
    const m = src.match(/const DUCKDB_VERSION = '([^']+)'/);
    const version = m?.[1];
    // The CDN URL is built as a template literal: @${DUCKDB_VERSION}/+esm
    // so the literal string does not appear in source — check the pattern instead.
    assert.ok(
      src.includes('@duckdb/duckdb-wasm@${DUCKDB_VERSION}'),
      'CDN URL does not use DUCKDB_VERSION variable'
    );
  });

  test('DUCKDB_MEMORY_LIMIT constant is defined', () => {
    assert.ok(src.includes('const DUCKDB_MEMORY_LIMIT ='), 'DUCKDB_MEMORY_LIMIT missing');
  });

  test('DUCKDB_MEMORY_LIMIT is used in SET statement', () => {
    assert.ok(
      src.includes("SET memory_limit=") && src.includes('DUCKDB_MEMORY_LIMIT'),
      'memory_limit SET statement not using DUCKDB_MEMORY_LIMIT'
    );
  });

  test('DUCKDB_MEMORY_LIMIT has valid format', () => {
    const m = src.match(/const DUCKDB_MEMORY_LIMIT = '([^']+)'/);
    assert.ok(m, 'DUCKDB_MEMORY_LIMIT not found');
    assert.match(m[1], /^\d+(KB|MB|GB)$/i,
      `DUCKDB_MEMORY_LIMIT should be e.g. '512MB', got: ${m[1]}`);
  });

  test('SET threads is absent (not supported by mvp/eh bundles)', () => {
    assert.ok(
      !src.includes("SET threads=") && !src.includes("SET threads ="),
      'SET threads found — this crashes the mvp/eh WASM bundles'
    );
  });

  test('selectBundle() is called (not hardcoded mvp)', () => {
    assert.ok(src.includes('selectBundle('), 'selectBundle() call missing');
  });

  test('bundleName is derived from selected bundle URL', () => {
    assert.ok(
      src.includes("includes('-eh.')"),
      'bundleName detection from URL missing'
    );
  });

  test('worker is created via Blob URL (same-origin workaround)', () => {
    assert.ok(src.includes('URL.createObjectURL'), 'Blob URL worker creation missing');
    assert.ok(src.includes('importScripts'), 'importScripts in Blob missing');
  });

  test('registerRemote uses direct URL in VIEW (not registerFileURL)', () => {
    // registerFileURL() should not be called — only mentioned in a comment
    const lines = src.split('\n').filter(l =>
      l.includes('registerFileURL') && !l.trim().startsWith('//')
    );
    assert.equal(lines.length, 0,
      `registerFileURL() call found (not in comment):\n${lines.join('\n')}`);
    assert.ok(
      src.includes("FROM '${url}'"),
      'registerRemote should embed URL directly in VIEW definition'
    );
  });

  test('arrowToRows converts BigInt to Number', () => {
    assert.ok(
      src.includes('typeof val === \'bigint\''),
      'BigInt → Number conversion missing from arrowToRows'
    );
  });

});

// ─────────────────────────────────────────────────────────────────────────────
describe('dist files', () => {

  let umd, esm;
  try {
    umd = readFileSync('dist/stratum-duckdb.umd.js', 'utf8');
    esm = readFileSync('dist/stratum-duckdb.esm.js', 'utf8');
  } catch {
    console.warn('dist files not found — run node build.mjs first');
    umd = esm = '';
  }

  test('UMD build sets global StratumDuckDB', () => {
    if (!umd) return;
    assert.ok(umd.includes('global.StratumDuckDB = factory()'));
  });

  test('UMD build has no stray export statements', () => {
    if (!umd) return;
    const stray = umd.split('\n').filter(l => /^export\s/.test(l.trim()));
    assert.equal(stray.length, 0, `Stray exports:\n${stray.join('\n')}`);
  });

  test('ESM build has default export', () => {
    if (!esm) return;
    assert.ok(esm.includes('export default StratumDuckDB'));
  });

  test('ESM build has named exports', () => {
    if (!esm) return;
    assert.ok(esm.includes('export { open, Database }'));
  });

  test('banner contains package version', () => {
    if (!umd) return;
    assert.ok(umd.includes(`stratum-duckdb v${packageJson.version}`));
  });

  test('banner URL uses stratum-toolkit org', () => {
    if (!umd) return;
    assert.ok(umd.includes('github.com/stratum-toolkit/stratum-duckdb'));
  });

  test('DUCKDB_VERSION in dist matches src', () => {
    if (!esm) return;
    const srcM  = src.match(/const DUCKDB_VERSION = '([^']+)'/);
    const distM = esm.match(/const DUCKDB_VERSION = '([^']+)'/);
    assert.ok(srcM && distM, 'DUCKDB_VERSION not found in src or dist');
    assert.equal(distM[1], srcM[1], 'DUCKDB_VERSION mismatch between src and dist');
  });

});

// ─────────────────────────────────────────────────────────────────────────────
describe('arrowToRows logic', () => {

  // Replicate arrowToRows from src/index.js without browser dependencies
  function arrowToRows(arrowTable) {
    if (!arrowTable || arrowTable.numRows === 0) return [];
    const schema  = arrowTable.schema.fields.map(f => f.name);
    const batches = arrowTable.batches;
    const rows    = [];
    for (const batch of batches) {
      const cols = schema.map(name => batch.getChild(name));
      for (let r = 0; r < batch.numRows; r++) {
        const obj = {};
        schema.forEach((name, c) => {
          const val = cols[c].get(r);
          obj[name] = typeof val === 'bigint' ? Number(val) : val;
        });
        rows.push(obj);
      }
    }
    return rows;
  }

  // Minimal Arrow-like mock
  function mockTable(schema, data) {
    return {
      numRows: data.length,
      schema: { fields: schema.map(name => ({ name })) },
      batches: [{
        numRows: data.length,
        getChild: (name) => ({
          get: (i) => data[i][schema.indexOf(name)],
        }),
      }],
    };
  }

  test('empty table returns empty array', () => {
    const result = arrowToRows({ numRows: 0, schema: { fields: [] }, batches: [] });
    assert.deepEqual(result, []);
  });

  test('null table returns empty array', () => {
    assert.deepEqual(arrowToRows(null), []);
  });

  test('single row maps correctly', () => {
    const table = mockTable(['name', 'pop'], [['Norway', 5450000]]);
    const rows  = arrowToRows(table);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Norway');
    assert.equal(rows[0].pop,  5450000);
  });

  test('multiple rows all map correctly', () => {
    const table = mockTable(
      ['iso3', 'gdp'],
      [['NOR', 593], ['SWE', 627], ['DNK', 406]]
    );
    const rows = arrowToRows(table);
    assert.equal(rows.length, 3);
    assert.equal(rows[1].iso3, 'SWE');
    assert.equal(rows[2].gdp,  406);
  });

  test('BigInt values are converted to Number', () => {
    const table = mockTable(['count'], [[BigInt(42)]]);
    const rows  = arrowToRows(table);
    assert.equal(typeof rows[0].count, 'number');
    assert.equal(rows[0].count, 42);
  });

  test('null values are preserved', () => {
    const table = mockTable(['name', 'note'], [['Iceland', null]]);
    const rows  = arrowToRows(table);
    assert.equal(rows[0].note, null);
  });

  test('string values remain strings', () => {
    const table = mockTable(['label'], [['hello']]);
    const rows  = arrowToRows(table);
    assert.equal(typeof rows[0].label, 'string');
  });

});

// ─────────────────────────────────────────────────────────────────────────────
describe('memory limit format', () => {

  // Valid DuckDB memory_limit values
  const valid   = ['512MB', '1GB', '256MB', '2GB', '128KB'];
  const invalid = ['512', 'MB', '1 GB', '', '0MB'];

  function isValidMemoryLimit(val) {
    return /^[1-9]\d*(KB|MB|GB)$/i.test(val);
  }

  for (const v of valid) {
    test(`"${v}" is a valid memory limit`, () => {
      assert.ok(isValidMemoryLimit(v));
    });
  }

  for (const v of invalid) {
    test(`"${v}" is not a valid memory limit`, () => {
      assert.ok(!isValidMemoryLimit(v));
    });
  }

});
