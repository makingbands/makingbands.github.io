# query-table.js — Drop-in module API

Copyright (c) 2026 makingbands. All rights reserved.
**PROPRIETARY — NOT OPEN SOURCE. NOT FREE TO REUSE, DOWNLOAD OR REDISTRIBUTE.**

Use `query-table.js` in any static HTML page, CMS template, or server-rendered
app with zero build step. It automatically converts HTML tables into in-memory
DuckDB-Wasm tables and gives each one an SQL omnibox.

## Quick start

```html
<!-- 1. Mark any existing HTML table -->
<table data-action="query-table" data-table-name="sensors">
  <thead>
    <tr>
      <th>sensor_id</th>
      <th>column1</th>
      <th>column2</th>
    </tr>
  </thead>
  <tbody>
    <tr><td>SN-01</td><td>12.4</td><td></td></tr>
    <tr><td>SN-02</td><td>19.2</td><td>Calibrated</td></tr>
    <tr><td>SN-03</td><td>13.8</td><td>NULL</td></tr>
  </tbody>
</table>

<!-- 2. Load the standalone ES module -->
<script type="module" src="./query-table.js"></script>
```

That's it. On page load every `table[data-action="query-table"]` gets an SQL
omnibox (input + Run SQL + Reset) inserted above it, and the table is replaced
by query results on every run.

## How it works

- The module loads DuckDB-Wasm from a CDN (`@duckdb/duckdb-wasm`) the first
  time a table is attached.
- On `DOMContentLoaded` (or immediately if the document is already parsed) it
  calls `initQueryTables(document)`.
- The table's rows are extracted from the DOM, registered as a DuckDB table
  (named from `data-table-name`, falling back to the element id, then
  `data_table`), and the original table markup is replaced by the rendered
  query result.
- Cell text is typed: numbers become numeric, `true`/`false` become booleans,
  empty strings and `null`/`NULL`/`N/A`/`n/a`/`NaN`/`—`/`–` become SQL NULL.
- Column names come from `th[data-column]` if present, otherwise from the
  header text, sanitised to lowercase snake_case (`"Max rain mm/h"` →
  `max_rain_mm_h`).

## Table attributes

| attribute | meaning |
|---|---|
| `data-action="query-table"` | marks the table for conversion (required) |
| `data-table-name="sensors"` | DuckDB table name (`table` in the omnibox is rewritten to it) |
| `data-page-size="500"` | maximum rows rendered (default 500) |
| `data-placeholder="SELECT * FROM table WHERE ..."` | omnibox placeholder text |

Per-cell control: a cell may set `data-value` (used instead of its text) so you
can keep display text separate from the queried value.

## Writing SQL in the omnibox

The table name `table` is rewritten to the real table name, so you don't need
to know it:

```sql
SELECT * FROM table
SELECT month, colmax_dbz FROM table WHERE colmax_dbz >= 25 ORDER BY colmax_dbz DESC
```

Bare clauses are also accepted (they are wrapped in `SELECT * FROM <table>`):

```sql
WHERE colmax_dbz > 10
ORDER BY month DESC
LIMIT 10
```

Anything else is passed through as SQL (aggregates, `GROUP BY`, subqueries,
joins, `CASE`, etc.).

## Autocomplete

The standalone module adds a small autocomplete to the omnibox: typing a word
pops a dropdown of matching column names (blue) and SQL keywords/aggregates
(grey). `ArrowUp`/`ArrowDown` move, `Enter`/`Tab` inserts, `Escape` closes.
Inside single quotes it stays quiet so string literals aren't disturbed.

## Correlation insights

After the table is loaded, the module computes Pearson correlations between
every pair of numeric columns (≥3 non-null pairs, |r| ≥ 0.45). Matching pairs
appear as clickable chips under the omnibox — `colA ↔ colB — Strong positive
linear relationship (n=35) (r = 0.91)`. Clicking one loads its query into the
omnibox and runs it (`SELECT colA, colB FROM table … ORDER BY colA DESC`).

## Programmatic API

```js
import { attachQueryTable, initQueryTables } from './query-table.js';

// attach all marked tables on the page (auto-runs on load as well)
const handles = await initQueryTables();          // [{ tableName, run }, ...]

// or attach one table explicitly
const { tableName, run } = await attachQueryTable(document.querySelector('#my-table'));
tableName;                       // sanitised DuckDB table name
await run('SELECT count(*) FROM table');
```

`attachQueryTable(table)` inserts the omnibox and returns
`{ tableName, run(sql) }`. `initQueryTables(root)` scans `root` for
`table[data-action="query-table"]` and returns a promise of all handles.
Calling `attachQueryTable` twice on the same table is a no-op.
