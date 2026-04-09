# stratum-duckdb

Run full analytical SQL against **Parquet, CSV, and JSON** files on any static
website — no server required. Powered by [DuckDB WASM](https://duckdb.org/docs/api/wasm/overview).

Part of the **Stratum** toolkit for publishing research data on static websites.

| | stratum-sqlite | **stratum-duckdb** |
|---|---|---|
| File format | `.sqlite` | `.parquet` `.csv` `.json` |
| Query language | Standard SQLite SQL | Full analytical SQL |
| Remote file query (no full download) | No | **Yes — HTTP range requests** |
| Join across remote files | No | **Yes** |
| Window functions | Limited | **Full** |
| Best for | Small–medium relational data | Large analytical / research data |

---

## How it works

DuckDB WASM runs the full DuckDB analytical engine in the browser using
WebAssembly. `stratum-duckdb` wraps the DuckDB WASM API with a simple
`open()` / `query()` interface and adds file registration helpers for both
local and remote files.

For **Parquet files on remote servers**, DuckDB uses HTTP range requests to
fetch only the row groups and columns each query needs — even for files
hundreds of megabytes in size.

```
Browser                                     Remote server (GitHub / Zenodo / S3)
  │                                               │
  │  SELECT country, AVG(life_exp) …              │
  │  FROM 'https://…/indicators.parquet'          │
  │  WHERE year = 2022                            │
  │                                               │
  ├── GET …indicators.parquet  Range: 0-7         │  ← Parquet footer (metadata)
  │   ← 404 bytes              ────────────────►  │
  │                                               │
  ├── GET …indicators.parquet  Range: 512-8192    │  ← Only year+country columns
  │   ← 7680 bytes             ────────────────►  │
  │                                               │
  │  Result: [{country:"NOR", avg:83.2}, …]       │
```

---

## Quick start

### For the demo site (local preview)

The fastest way to get the demo running locally is the included setup script:

```bash
git clone https://github.com/stratum-toolkit/stratum-duckdb
cd stratum-duckdb
node build.mjs          # build the library
bash setup.sh           # download the two DuckDB binary files
python3 -m http.server 8000 --directory docs
# open http://localhost:8000
```

`setup.sh` downloads `duckdb-browser-mvp.worker.js` and `duckdb-mvp.wasm`
from jsDelivr into `docs/libs/duckdb/` and copies the built library there.
These two binary files are in `.gitignore` — the CI pipeline downloads them
fresh on every deploy.

### Option A — Self-hosted (for your own project)

**Step 1:** Download the two binary files into your project:

```bash
mkdir -p libs/duckdb
BASE="https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm/dist"
curl -sSfL "$BASE/duckdb-browser-mvp.worker.js" -o libs/duckdb/duckdb-browser-mvp.worker.js
curl -sSfL "$BASE/duckdb-mvp.wasm"              -o libs/duckdb/duckdb-mvp.wasm
```

> **Why only two files?** The DuckDB main JS module is an ES module that
> [cannot be served as a plain `<script>` tag](https://duckdb.org/docs/current/clients/wasm/deploying_duckdb_wasm).
> It is loaded automatically from jsDelivr CDN via dynamic `import()` at
> runtime (~100 KB compressed, CDN-cached). Only the two binary companion files
> need to be self-hosted.

**Step 2:** Download `stratum-duckdb.esm.js` from the
[Releases page](https://github.com/stratum-toolkit/stratum-duckdb/releases) and
place it alongside the DuckDB files.

**Step 3:** Use in your HTML:

```html
<!-- All pages need type="module" for dynamic import() to work -->
<script type="module">
  // stratum-duckdb is loaded as an ES module (dynamic import required)
  const StratumDuckDB = (await import('libs/duckdb/stratum-duckdb.esm.js')).default;

  const db = await StratumDuckDB.open({
    duckdbPath: 'libs/duckdb/',  // folder with worker.js and .wasm
  });

  // Register local files (served from the same site)
  await db.registerFile("countries",  "data/countries.parquet");
  await db.registerFile("indicators", "data/indicators.parquet");

  // Full analytical SQL
  const rows = await db.query(`
    SELECT
      c.name,
      i.life_expectancy,
      RANK() OVER (ORDER BY i.life_expectancy DESC) AS rank
    FROM countries c
    JOIN indicators i ON c.iso3 = i.country_iso
    WHERE i.year = 2022
    ORDER BY rank
  `);
  console.log(rows);
</script>
```

### Option B — npm + bundler

```bash
npm install stratum-duckdb
```

```js
import StratumDuckDB from 'stratum-duckdb';

const db = await StratumDuckDB.open({ duckdbPath: '/libs/duckdb/' });
await db.registerFile('countries', 'data/countries.parquet');
const rows = await db.query('SELECT * FROM countries');
```

---

## API

### `StratumDuckDB.open(options)` → `Promise<Database>`

Initialises DuckDB WASM and returns a `Database`.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `duckdbPath` | `string` | jsDelivr CDN | Path to folder containing `duckdb-browser-mvp.js`, `duckdb-browser-mvp.worker.js`, and `duckdb-mvp.wasm`. |
| `bundle` | `'mvp'\|'eh'` | `'mvp'` | WASM bundle variant. `mvp` = broadest compatibility. `eh` = exception handling, slightly faster. |
| `siteRoot` | `string` | `location.origin` | Base URL for resolving relative paths in `registerFile()`. |

### `db.query(sql)` → `Promise<Array<Object>>`

Run any SQL and return rows as plain objects.

```js
await db.query(`
  SELECT subregion, ROUND(AVG(gdp_usd_bn),1) AS avg_gdp
  FROM countries
  GROUP BY subregion
  ORDER BY avg_gdp DESC
`)
// → [{ subregion: "Northern America", avg_gdp: 9200.3 }, …]
```

### `db.registerFile(alias, filePath)` → `Promise<void>`

Download a local file and register it as a named view. Supported formats:
`.parquet`, `.csv`, `.json`.

```js
await db.registerFile('my_data', 'data/my_data.parquet')
await db.query('SELECT * FROM my_data LIMIT 10')
```

### `db.registerRemote(alias, url)` → `Promise<void>`

Register a remote HTTPS file as a named view using HTTP range requests.
The file is **never fully downloaded** — DuckDB fetches only what each
query needs.

```js
await db.registerRemote('indicators',
  'https://github.com/org/repo/releases/download/v1/indicators.parquet')
await db.query('SELECT * FROM indicators WHERE year = 2022')
```

### `db.views()` → `Promise<string[]>`

List all registered view names.

### `db.describe(name)` → `Promise<Array<Object>>`

Return column types for a view or table (equivalent to `DESCRIBE`).

### `db.count(name)` → `Promise<number>`

Return total row count.

### `db.close()` → `Promise<void>`

Close the connection and free resources.

---

## Quarto / ObservableJS integration

Add `_duckdb-init.html` to your project root:

```html
<!-- _duckdb-init.html -->
<script>
(function () {
  var siteLibScript = document.querySelector('script[src*="site_libs/"]');
  var root = siteLibScript
    ? siteLibScript.getAttribute('src').replace(/site_libs\/.*$/, '')
    : '';
  window._duckdbBase = root + 'libs/duckdb/';
  window._duckdbReady = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = window._duckdbBase + 'duckdb-browser-mvp.js';
    s.onload = function () {
      var lib = window.duckdb;
      var workerUrl = URL.createObjectURL(
        new Blob(
          ['importScripts("' + window._duckdbBase + 'duckdb-browser-mvp.worker.js");'],
          { type: 'text/javascript' }
        )
      );
      var worker = new Worker(workerUrl);
      URL.revokeObjectURL(workerUrl);
      var db = new lib.AsyncDuckDB(new lib.ConsoleLogger(), worker);
      db.instantiate(window._duckdbBase + 'duckdb-mvp.wasm')
        .then(function () { resolve({ lib: lib, db: db }); })
        .catch(reject);
    };
    s.onerror = function () { reject(new Error('DuckDB load failed: ' + s.src)); };
    document.head.appendChild(s);
  });
}());
</script>
```

In `_quarto.yml`:

```yaml
format:
  html:
    include-in-header: _duckdb-init.html
project:
  resources:
    - libs/duckdb/
    - data/
```

In any `.qmd` file:

````{ojs}
db = {
  const { db: rawDb } = await window._duckdbReady;
  const conn = await rawDb.connect();

  // Register files
  const resp = await fetch(window._duckdbBase.replace('libs/duckdb/','') + 'data/indicators.parquet');
  await rawDb.registerFileBuffer('indicators.parquet', new Uint8Array(await resp.arrayBuffer()));
  await conn.query("CREATE OR REPLACE VIEW indicators AS SELECT * FROM 'indicators.parquet'");

  return {
    query: async (sql) => {
      const result = await conn.query(sql);
      const schema = result.schema.fields.map(f => f.name);
      return result.toArray().map(row =>
        Object.fromEntries(schema.map(c => [c, row[c]]))
      );
    }
  };
}

rows = db.query("SELECT * FROM indicators WHERE year = 2022 ORDER BY life_expectancy DESC")
Inputs.table(await rows)
````

---

## Creating Parquet files for your research data

### Python (pyarrow)

```python
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

df = pd.read_csv("my_data.csv")
pq.write_table(pa.Table.from_pandas(df), "docs/data/my_data.parquet",
               compression="snappy")
```

### R (arrow)

```r
library(arrow)
df <- read.csv("my_data.csv")
write_parquet(df, "docs/data/my_data.parquet")
```

### From an existing SQLite database

```python
import sqlite3, pandas as pd, pyarrow.parquet as pq, pyarrow as pa

con = sqlite3.connect("my.sqlite")
for table in ["countries", "indicators"]:
    df = pd.read_sql(f"SELECT * FROM {table}", con)
    pq.write_table(pa.Table.from_pandas(df),
                   f"docs/data/{table}.parquet", compression="snappy")
```

---

## Hosting your data

| Host | Free | Parquet range requests |
|------|------|----------------------|
| **GitHub Pages** (same origin) | ✓ | ✓ |
| **GitHub Releases** | ✓ | ✓ |
| **Zenodo** | ✓ | ✓ |
| **Hugging Face Datasets** | ✓ | ✓ |
| **AWS Open Data / S3** | varies | ✓ (configure CORS) |
| **Cloudflare R2** | free tier | ✓ (configure CORS) |

---

## Developing this library

```bash
git clone https://github.com/stratum-toolkit/stratum-duckdb
cd stratum-duckdb

# Build dist bundles
node build.mjs

# Create demo data (CSV + Parquet)
python3 scripts/create_demo_data.py
# or
Rscript scripts/create_demo_data.R

# Download the two DuckDB binary files and copy the built library (one command)
bash setup.sh

# Serve demo site
python3 -m http.server 8000 --directory docs
# open http://localhost:8000
```

---

## License

MIT
