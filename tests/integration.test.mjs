// tests/integration.test.mjs
// Integration tests for stratum-duckdb — runs in a real browser via Playwright.
// Requires: npm install --save-dev @playwright/test  &&  npx playwright install chromium
// Run with:  node --test tests/integration.test.mjs

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';

const MIME = {
  '.html': 'text/html',
  '.js':   'application/javascript',
  '.mjs':  'application/javascript',
  '.wasm': 'application/wasm',
  '.css':  'text/css',
  '.json': 'application/json',
  '.csv':  'text/csv',
  '.parquet': 'application/octet-stream',
};

// ── Skip gracefully if Playwright is not installed ────────────────────────────
let chromium;
try {
  ({ chromium } = await import('@playwright/test'));
} catch {
  console.warn('⚠  @playwright/test not installed — skipping integration tests.');
  console.warn('   Install with: npm install --save-dev @playwright/test');
  console.warn('   Then:         npx playwright install chromium');
  process.exit(0);
}

// ── Skip if DuckDB binaries are not present (setup.sh not yet run) ───────────
if (!existsSync('docs/libs/duckdb/duckdb-mvp.wasm')) {
  console.warn('⚠  docs/libs/duckdb/duckdb-mvp.wasm not found — skipping integration tests.');
  console.warn('   Run: bash setup.sh');
  process.exit(0);
}

let server, port, browser, page;

before(async () => {
  server = createServer((req, res) => {
    const filePath = join('docs', req.url === '/' ? '/index.html' : req.url);
    if (!existsSync(filePath)) { res.writeHead(404); res.end(); return; }
    const ext  = extname(filePath);
    const mime = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(readFileSync(filePath));
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;

  browser = await chromium.launch();
  page    = await browser.newPage();
  page.on('console', msg => {
    if (msg.type() === 'error') console.error('  [browser]', msg.text());
  });
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => server?.close(resolve));
});

// ─────────────────────────────────────────────────────────────────────────────
describe('stratum-duckdb integration', () => {

  test('home page loads without errors', async () => {
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}/`, { timeout: 60000 });
    // Wait for DuckDB to initialise (can take ~10 s on first load)
    await page.waitForSelector('.status.ok', { timeout: 60000 });

    assert.equal(errors.length, 0, `Page errors: ${errors.join(', ')}`);
  });

  test('status shows DuckDB ready', async () => {
    const text = await page.textContent('#status');
    assert.ok(text.includes('✓'), `Expected success status, got: ${text}`);
    assert.ok(text.includes('DuckDB'), `Expected DuckDB in status, got: ${text}`);
  });

  test('GDP table renders with 8 rows', async () => {
    const rows = await page.$$('#gdp-out table tbody tr');
    assert.equal(rows.length, 8, `Expected 8 GDP rows, got: ${rows.length}`);
  });

  test('join table renders all 20 countries', async () => {
    const rows = await page.$$('#join-out table tbody tr');
    assert.equal(rows.length, 20, `Expected 20 join rows, got: ${rows.length}`);
  });

  test('language table renders country names', async () => {
    const cells = await page.$$eval(
      '#lang-out table tbody td:first-child',
      tds => tds.map(td => td.textContent)
    );
    assert.ok(cells.includes('Norway'),  'Norway missing from language table');
    assert.ok(cells.includes('Finland'), 'Finland missing from language table');
  });

  test('StratumDuckDB.open() returns Database with correct methods', async () => {
    const result = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      return {
        hasQuery:         typeof db.query          === 'function',
        hasRegisterFile:  typeof db.registerFile   === 'function',
        hasRegisterRemote:typeof db.registerRemote === 'function',
        hasViews:         typeof db.views          === 'function',
        hasDescribe:      typeof db.describe       === 'function',
        hasCount:         typeof db.count          === 'function',
        hasClose:         typeof db.close          === 'function',
      };
    });
    for (const [key, val] of Object.entries(result)) {
      assert.ok(val, `db.${key.replace('has', '').toLowerCase()}() missing`);
    }
  });

  test('db.registerFile() + db.query() returns correct rows', async () => {
    const rows = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerFile('countries', 'data/countries.csv');
      return db.query('SELECT name FROM countries ORDER BY name LIMIT 3');
    });
    assert.equal(rows.length, 3);
    assert.ok(rows.every(r => typeof r.name === 'string'));
    // Results should be alphabetical
    assert.ok(rows[0].name <= rows[1].name && rows[1].name <= rows[2].name);
  });

  test('db.count() returns correct row count', async () => {
    const count = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerFile('countries', 'data/countries.csv');
      return db.count('countries');
    });
    assert.equal(count, 20, `Expected 20 countries, got: ${count}`);
  });

  test('window function (RANK) works correctly', async () => {
    const rows = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerFile('countries', 'data/countries.csv');
      return db.query(`
        SELECT name, gdp_usd_bn,
               RANK() OVER (ORDER BY gdp_usd_bn DESC) AS rnk
        FROM countries
        ORDER BY rnk
        LIMIT 3
      `);
    });
    assert.equal(rows.length, 3);
    assert.equal(rows[0].rnk, 1, 'Top country should have rank 1');
    assert.ok(rows[0].gdp_usd_bn >= rows[1].gdp_usd_bn, 'Ranks not in descending GDP order');
  });

  test('JOIN across two files works', async () => {
    const rows = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerFile('countries',  'data/countries.csv');
      await db.registerFile('indicators', 'data/indicators.csv');
      return db.query(`
        SELECT c.name, i.life_expectancy
        FROM countries c
        JOIN indicators i ON c.iso3 = i.country_iso AND i.year = 2022
        WHERE c.iso3 = 'NOR'
      `);
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Norway');
    assert.ok(rows[0].life_expectancy > 80, 'Norway life expectancy should be > 80');
  });

  test('db.describe() returns column metadata', async () => {
    const cols = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerFile('countries', 'data/countries.csv');
      return db.describe('countries');
    });
    const names = cols.map(c => c.column_name);
    assert.ok(names.includes('name'),    'name column missing');
    assert.ok(names.includes('iso3'),    'iso3 column missing');
    assert.ok(names.includes('region'),  'region column missing');
  });

  test('STRING_AGG analytical function works', async () => {
    const rows = await page.evaluate(async () => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerFile('languages', 'data/languages.csv');
      return db.query(`
        SELECT country_iso,
               STRING_AGG(language, ', ') FILTER (WHERE official = 1)
                 AS official_langs
        FROM languages
        WHERE country_iso = 'FIN'
        GROUP BY country_iso
      `);
    });
    assert.equal(rows.length, 1);
    assert.ok(rows[0].official_langs.includes('Finnish'), 'Finnish missing');
    assert.ok(rows[0].official_langs.includes('Swedish'), 'Swedish missing');
  });

  test('db.registerRemote() creates a queryable view', async () => {
    // Uses a local URL that the test server serves — avoids real network dep
    const count = await page.evaluate(async (port) => {
      const StratumDuckDB =
        (await import('./libs/duckdb/stratum-duckdb.esm.js')).default;
      const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
      await db.registerRemote(
        'remote_countries',
        `http://127.0.0.1:${port}/data/countries.csv`
      );
      const rows = await db.query('SELECT COUNT(*) AS n FROM remote_countries');
      return rows[0].n;
    }, port);
    assert.equal(count, 20, `Expected 20 rows via registerRemote, got: ${count}`);
  });

});
