/* stratum-duckdb v0.1.3 | MIT | https://github.com/stratum-toolkit/stratum-duckdb */
(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined'
    ? module.exports = factory()
    : (global = typeof globalThis !== 'undefined' ? globalThis : global || self,
       global.StratumDuckDB = factory());
})(this, function () {
  'use strict';
/**
 * stratum-duckdb
 * Run analytical SQL queries against Parquet, CSV, and JSON files
 * on any static website — no server required.
 *
 * Part of the Stratum toolkit for static research websites.
 * Sister library: stratum-sqlite  (SQLite databases, smaller datasets)
 *
 * Key advantages over stratum-sqlite:
 *  - Queries remote files directly via HTTP range requests (no full download)
 *  - Native Parquet, CSV, and JSON support
 *  - Full analytical SQL: window functions, PIVOT, UNNEST, GROUP BY ROLLUP, …
 *  - Join across multiple remote files in one query
 *  - Suitable for large datasets (hundreds of MB to GB)
 *
 * Architecture note — why DuckDB loads differently from sql.js:
 *  The DuckDB WASM main module is an ES module that cannot be served as a
 *  plain <script> tag. It is always loaded via dynamic import() from jsDelivr
 *  CDN (~100 KB compressed). Only the two binary companion files
 *  (duckdb-browser-mvp.worker.js and duckdb-mvp.wasm, ~6 MB total) need to
 *  be self-hosted. This is the officially supported approach for static sites.
 *
 * @license MIT
 */

// ── DuckDB WASM version — MUST match the version in setup.sh ───────────────
// The `latest` npm tag for @duckdb/duckdb-wasm often points to a dev/pre-release
// build. Loading the main JS module from an unversioned CDN URL while the local
// worker and WASM files are from a different release causes a WASM ABI mismatch
// (_setThrew is not defined). We pin ALL components to the same stable version.
//
// To upgrade: update DUCKDB_VERSION here AND in setup.sh, then run:
//   node build.mjs && bash setup.sh
const DUCKDB_VERSION = '1.29.0';
const DUCKDB_ESM_CDN = `https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${DUCKDB_VERSION}/+esm`;

// ── Default memory limit for the DuckDB connection ───────────────────────
// The mvp and eh bundles are single-threaded and run entirely in-browser,
// so available memory is shared with the rest of the page.
// 512 MB is a conservative default that works on most devices.
// Increase this for large Parquet files or complex analytical queries, e.g.:
//   const DUCKDB_MEMORY_LIMIT = '2GB';
// Valid units: KB, MB, GB  (case-insensitive)
const DUCKDB_MEMORY_LIMIT = '512MB';

// ── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Convert an Apache Arrow Table (returned by DuckDB) to an array of
 * plain JS objects, which is the format all Stratum libraries use.
 *
 * @param {import('@apache-arrow').Table} arrowTable
 * @returns {Array<Object>}
 */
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
        // BigInt → Number for JSON-serialisability
        obj[name] = typeof val === 'bigint' ? Number(val) : val;
      });
      rows.push(obj);
    }
  }
  return rows;
}

// ── Database wrapper ─────────────────────────────────────────────────────────

class Database {
  /**
   * @param {object} conn      - DuckDB AsyncConnection
   * @param {object} duckdbLib - the @duckdb/duckdb-wasm module
   * @param {object} rawDb     - the AsyncDuckDB instance
   * @param {string} base      - resolved base path for local file registration
   */
  constructor(conn, duckdbLib, rawDb, base) {
    this._conn  = conn;
    this._ddb   = duckdbLib;
    this._db    = rawDb;
    this._base  = base;
    this._registered = new Set();
  }

  // ── Core query ─────────────────────────────────────────────────────────────

  /**
   * Run any SQL statement and return results as an array of plain objects.
   * Remote URLs (https://…) and local file names both work in FROM clauses.
   *
   * @param {string} sql
   * @returns {Promise<Array<Object>>}
   *
   * @example
   * // Local file registered with registerFile() or registerRemote()
   * await db.query("SELECT * FROM countries LIMIT 10")
   *
   * @example
   * // Inline remote URL — DuckDB fetches only needed column chunks
   * await db.query(`
   *   SELECT country_iso, AVG(life_expectancy)
   *   FROM 'https://example.com/indicators.parquet'
   *   GROUP BY 1 ORDER BY 2 DESC
   * `)
   */
  async query(sql) {
    const result = await this._conn.query(sql);
    return arrowToRows(result);
  }

  // ── File registration ──────────────────────────────────────────────────────

  /**
   * Register a local file (served from the same site) as a named table alias.
   * The file is downloaded once and buffered in DuckDB's virtual filesystem.
   * Subsequent queries against the alias name hit the in-memory buffer.
   *
   * @param {string} alias    - Table alias used in SQL, e.g. "countries"
   * @param {string} filePath - Path relative to the site root, e.g. "data/countries.parquet"
   *
   * @example
   * await db.registerFile('countries', 'data/countries.parquet')
   * await db.query("SELECT name, gdp_usd_bn FROM countries ORDER BY 2 DESC")
   */
  async registerFile(alias, filePath) {
    if (this._registered.has(alias)) return;
    const url      = this._base + filePath;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`stratum-duckdb: fetch failed (${response.status}) ${url}`);
    const buffer = await response.arrayBuffer();
    const ext    = filePath.split('.').pop().toLowerCase();
    const vfsName = `${alias}.${ext}`;
    await this._db.registerFileBuffer(vfsName, new Uint8Array(buffer));
    await this._conn.query(`CREATE OR REPLACE VIEW "${alias}" AS SELECT * FROM '${vfsName}'`);
    this._registered.add(alias);
  }

  /**
   * Register a remote URL (GitHub Releases, Zenodo, S3, …) as a named alias.
   * DuckDB uses HTTP range requests to fetch only the data each query needs —
   * for Parquet files this means it never downloads the whole file.
   *
   * Requires the remote server to support:
   *   - CORS  (Access-Control-Allow-Origin: *)
   *   - Range requests  (Accept-Ranges: bytes)
   * GitHub Releases and most public data repositories satisfy both.
   *
   * @param {string} alias - Table alias used in SQL
   * @param {string} url   - Full https:// URL to the file
   *
   * @example
   * await db.registerRemote('indicators',
   *   'https://github.com/org/repo/releases/download/v1/indicators.parquet')
   * await db.query("SELECT * FROM indicators WHERE year = 2022")
   */
  async registerRemote(alias, url) {
    if (this._registered.has(alias)) return;
    // Embed the URL directly in the VIEW definition rather than using
    // registerFileURL() + a VFS name. The registerFileURL() API takes a
    // DuckDBDataProtocol enum constant that changed between versions, making
    // it fragile. DuckDB WASM handles https:// URLs natively in FROM clauses
    // via its built-in httpfs layer — no VFS registration needed.
    await this._conn.query(
      `CREATE OR REPLACE VIEW "${alias}" AS SELECT * FROM '${url}'`
    );
    this._registered.add(alias);
  }

  // ── Schema helpers ─────────────────────────────────────────────────────────

  /**
   * List registered views (aliases created via registerFile / registerRemote).
   * @returns {Promise<string[]>}
   */
  async views() {
    const rows = await this.query(
      "SELECT table_name FROM information_schema.tables WHERE table_type = 'VIEW' ORDER BY table_name"
    );
    return rows.map(r => r.table_name);
  }

  /**
   * Describe the columns of a view or table.
   * @param {string} name
   * @returns {Promise<Array<{column_name, column_type, null, key, default, extra}>>}
   */
  async describe(name) {
    return this.query(`DESCRIBE "${name}"`);
  }

  /**
   * Count rows in a view or table.
   * @param {string} name
   * @returns {Promise<number>}
   */
  async count(name) {
    const rows = await this.query(`SELECT COUNT(*) AS n FROM "${name}"`);
    return rows[0]?.n ?? 0;
  }

  /**
   * Close the connection and release resources.
   */
  async close() {
    await this._conn.close();
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * @typedef {Object} OpenOptions
 * @property {string} [duckdbPath] - Path to the folder containing the two
 *                                   self-hosted binary files:
 *                                     duckdb-browser-mvp.worker.js
 *                                     duckdb-mvp.wasm
 *                                   e.g. "libs/duckdb/" or an absolute URL.
 *                                   When omitted, both binaries are loaded
 *                                   from jsDelivr CDN automatically.
 * @property {string} [siteRoot]  - Base URL prepended when resolving relative
 *                                  paths in registerFile(). Defaults to
 *                                  window.location.origin + pathname directory.
 */

/**
 * Initialise a DuckDB WASM instance and return a Database ready to query.
 *
 * The DuckDB main JS module is always loaded from jsDelivr CDN via dynamic
 * import() — this is the officially supported approach for static sites.
 * Only the two companion binary files (.worker.js + .wasm, ~6 MB total) need
 * to be self-hosted when duckdbPath is provided.
 *
 * @param {OpenOptions} options
 * @returns {Promise<Database>}
 *
 * @example <caption>Self-hosted worker + wasm (recommended for production)</caption>
 * const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
 * await db.registerFile('countries', 'data/countries.parquet');
 * const rows = await db.query('SELECT * FROM countries');
 *
 * @example <caption>Full CDN — nothing to download locally</caption>
 * const db = await StratumDuckDB.open();
 * await db.registerFile('countries', 'data/countries.csv');
 * const rows = await db.query('SELECT * FROM countries LIMIT 10');
 *
 * @example <caption>Remote Parquet — no registration needed</caption>
 * const db = await StratumDuckDB.open();
 * const rows = await db.query(
 *   "SELECT * FROM 'https://example.com/big-dataset.parquet' LIMIT 100"
 * );
 */
async function open(options = {}) {
  // ── 1. Load DuckDB main module from pinned CDN version ───────────────────
  // Dynamic import() is the only supported way to load the DuckDB main module
  // on a static site. The DUCKDB_VERSION constant must match setup.sh.
  const duckdb = await import(DUCKDB_ESM_CDN);

  // ── 2. Determine which bundle the browser supports (mvp or eh) ────────────
  // CRITICAL: selectBundle() checks browser WASM capabilities and picks either
  // the 'mvp' (broad compatibility) or 'eh' (exception-handling, faster on
  // modern browsers) bundle. The worker, WASM binary, and JS wrapper MUST all
  // come from the same bundle or you get "_setThrew is not defined".
  // getJsDelivrBundles() returns version-pinned CDN URLs matching DUCKDB_VERSION.
  const jsBundles = duckdb.getJsDelivrBundles();
  const selected  = await duckdb.selectBundle(jsBundles);

  // Extract bundle name ('mvp' or 'eh') from the CDN URL so we can build the
  // correct local filenames when duckdbPath is provided.
  const bundleName = selected.mainModule.includes('-eh.') ? 'eh' : 'mvp';

  let mainModule    = selected.mainModule;   // CDN URL by default
  let mainWorker    = selected.mainWorker;   // CDN URL by default
  let pthreadWorker = selected.pthreadWorker || null;

  if (options.duckdbPath) {
    // User is self-hosting the binary files. We use the bundle name detected
    // above to pick the matching local filenames (duckdb-mvp.wasm or
    // duckdb-eh.wasm, etc.). setup.sh downloads BOTH bundles so the right
    // one is always present regardless of what selectBundle() picks.
    const base = options.duckdbPath.replace(/\/?$/, '/');
    const abs  = base.startsWith('http')
      ? base
      : new URL(base, window.location.href).href;
    mainModule = abs + `duckdb-${bundleName}.wasm`;
    mainWorker = abs + `duckdb-browser-${bundleName}.worker.js`;
    // pthreadWorker is only needed for the COI threaded bundle — leave as CDN
    // URL or null for mvp/eh single-threaded bundles.
  }

  // ── 3. Create a same-origin Web Worker via a Blob URL ─────────────────────
  const workerBlobUrl = URL.createObjectURL(
    new Blob([`importScripts("${mainWorker}");`], { type: 'text/javascript' })
  );
  const worker = new Worker(workerBlobUrl);
  URL.revokeObjectURL(workerBlobUrl);

  // ── 4. Instantiate AsyncDuckDB ────────────────────────────────────────────
  // Pass pthreadWorker as the second argument — it is null for mvp/eh bundles
  // but required for the COI threaded bundle.
  const logger = new duckdb.ConsoleLogger();
  const db     = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(mainModule, pthreadWorker);

  // ── 5. Open connection with read-only analytical defaults ─────────────────
  const conn = await db.connect();
  // memory_limit is safe to set on the single-threaded mvp/eh bundles.
  // threads must NOT be set — both bundles are compiled without thread
  // support and throw "DuckDB was compiled without threads!" if you try.
  await conn.query(`SET memory_limit='${DUCKDB_MEMORY_LIMIT}'`);

  const siteRoot = options.siteRoot
    ? options.siteRoot.replace(/\/?$/, '/')
    : new URL('.', window.location.href).href;

  return new Database(conn, duckdb, db, siteRoot);
}

const StratumDuckDB = { open, Database };



  return StratumDuckDB;
});
