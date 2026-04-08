/* stratum-duckdb v1.0.0 | MIT | https://github.com/YOUR_USERNAME/stratum-duckdb */
(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? module.exports = factory() :
  (global = typeof globalThis !== 'undefined' ? globalThis : global || self,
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
 * @license MIT
 */

// ── DuckDB WASM bundle URLs ──────────────────────────────────────────────────
// Two bundles are available:
//   mvp  – broadest browser compatibility (no WASM exceptions)
//   eh   – exception handling, better error messages, slightly faster
// We default to mvp for maximum compatibility. Override with duckdbPath option.
const DUCKDB_CDN = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/dist/';

const BUNDLES = {
  mvp: {
    mainModule:   'duckdb-mvp.wasm',
    mainWorker:   'duckdb-browser-mvp.worker.js',
    module:       'duckdb-browser-mvp.mjs',        // not used — loaded via UMD
  },
  eh: {
    mainModule:   'duckdb-eh.wasm',
    mainWorker:   'duckdb-browser-eh.worker.js',
    module:       'duckdb-browser-eh.mjs',
  },
};

// ── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Inject a <script> tag and return a promise that resolves when loaded.
 * Skips if already present.
 */
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.crossOrigin = 'anonymous';
    s.onload  = resolve;
    s.onerror = () => reject(new Error(`stratum-duckdb: failed to load ${src}`));
    document.head.appendChild(s);
  });
}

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
    // DuckDB HTTP protocol: fetch via range requests, no full download
    await this._db.registerFileURL(
      `${alias}_remote`,
      url,
      4,    // DuckDBDataProtocol.HTTP = 4
      false // allowFallback
    );
    await this._conn.query(
      `CREATE OR REPLACE VIEW "${alias}" AS SELECT * FROM '${alias}_remote'`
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
 * @property {string} [duckdbPath]  - Base path/URL for DuckDB WASM files.
 *                                    Defaults to jsDelivr CDN.
 *                                    Set to "libs/duckdb/" when self-hosting.
 * @property {'mvp'|'eh'} [bundle] - WASM bundle variant. Default: 'mvp'.
 *                                    'eh' gives better error messages.
 * @property {string} [siteRoot]   - Base URL for resolving relative file paths
 *                                   in registerFile(). Defaults to location.origin.
 */

/**
 * Initialise a DuckDB WASM instance and return a Database ready to query.
 *
 * @param {OpenOptions} options
 * @returns {Promise<Database>}
 *
 * @example <caption>Self-hosted (recommended)</caption>
 * const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
 * await db.registerFile('countries', 'data/countries.parquet');
 * const rows = await db.query('SELECT * FROM countries');
 *
 * @example <caption>Remote file — no registration needed</caption>
 * const db = await StratumDuckDB.open({ duckdbPath: 'libs/duckdb/' });
 * const rows = await db.query(`
 *   SELECT * FROM 'https://example.com/big-dataset.parquet' LIMIT 100
 * `);
 *
 * @example <caption>Join across two remote files</caption>
 * await db.registerRemote('countries',  'https://…/countries.parquet');
 * await db.registerRemote('indicators', 'https://…/indicators.parquet');
 * const rows = await db.query(`
 *   SELECT c.name, i.life_expectancy
 *   FROM countries c JOIN indicators i ON c.iso3 = i.country_iso
 *   WHERE i.year = 2022
 *   ORDER BY i.life_expectancy DESC
 * `);
 */
async function open(options = {}) {
  const base    = (options.duckdbPath || DUCKDB_CDN).replace(/\/?$/, '/');
  const variant = options.bundle || 'mvp';
  const bundle  = BUNDLES[variant];
  if (!bundle) throw new Error(`stratum-duckdb: unknown bundle "${variant}". Use "mvp" or "eh".`);

  // Determine site root for registerFile() path resolution
  const siteRoot = options.siteRoot
    ? options.siteRoot.replace(/\/?$/, '/')
    : window.location.origin + '/';

  // ── 1. Load the DuckDB UMD script ──────────────────────────────────────────
  // The UMD build sets window.duckdb as a global.
  const umdUrl = base + 'duckdb-browser-mvp.js';
  await loadScript(umdUrl);

  if (typeof window.duckdb === 'undefined') {
    throw new Error('stratum-duckdb: DuckDB UMD script loaded but window.duckdb is not set. Check duckdbPath.');
  }

  const duckdbLib = window.duckdb;

  // ── 2. Create the Web Worker using a Blob URL ──────────────────────────────
  // The worker must be same-origin. We create it from a Blob that simply
  // importScripts() the real worker file (which can be on any URL).
  const workerUrl = URL.createObjectURL(
    new Blob(
      [`importScripts("${base}${bundle.mainWorker}");`],
      { type: 'text/javascript' }
    )
  );
  const worker = new Worker(workerUrl);
  URL.revokeObjectURL(workerUrl);  // free the blob URL immediately

  // ── 3. Instantiate AsyncDuckDB ────────────────────────────────────────────
  const logger = new duckdbLib.ConsoleLogger();
  const db     = new duckdbLib.AsyncDuckDB(logger, worker);
  await db.instantiate(base + bundle.mainModule);

  // ── 4. Open a connection ──────────────────────────────────────────────────
  const conn = await db.connect();

  // Performance-oriented defaults for a read-only analytical workload
  await conn.query("SET memory_limit='512MB'");
  await conn.query("SET threads=2");

  return new Database(conn, duckdbLib, db, siteRoot);
}

const StratumDuckDB = { open, Database };



  return StratumDuckDB;
});
