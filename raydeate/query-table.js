/**
 * query-table.js — Drop-in HTML table SQL engine powered by DuckDB-Wasm
 *
 * Copyright (c) 2026 makingbands. All rights reserved.
 *
 * PROPRIETARY — NOT OPEN SOURCE. NOT FREE TO REUSE, DOWNLOAD OR REDISTRIBUTE.
 * No permission is granted to copy, modify, download, distribute, redistribute,
 * sublicense, or use this file, in whole or in part, outside makingbands
 * projects without prior written permission. Unauthorised use is prohibited.
 *
 * Usage:
 *   <table data-action="query-table" data-table-name="sensors">...</table>
 *   <script type="module" src="./query-table.js"></script>
 */
import * as duckdb from 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev57.0/+esm';

const NULL_TOKENS = new Set(['', 'null', 'NULL', 'N/A', 'n/a', 'NaN', '—', '–']);
let sessionPromise = null;

async function getDuckDB() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const bundles = duckdb.getJsDelivrBundles();
      const bundle = await duckdb.selectBundle(bundles);
      const workerUrl = URL.createObjectURL(
        new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' })
      );
      const worker = new Worker(workerUrl);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      URL.revokeObjectURL(workerUrl);
      const conn = await db.connect();
      return { db, conn };
    })();
  }
  return sessionPromise;
}

function quoteId(id) {
  return `"${String(id).replace(/"/g, '""')}"`;
}

function sanitizeId(raw, index = 0) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return `column_${index + 1}`;
  return /^[0-9]/.test(cleaned) ? `col_${cleaned}` : cleaned;
}

function parseCell(raw) {
  const s = String(raw || '').trim();
  if (NULL_TOKENS.has(s)) return null;
  if (s.toLowerCase() === 'true') return true;
  if (s.toLowerCase() === 'false') return false;
  if (/^0[0-9]+$/.test(s)) return s;
  const numCandidate = s.replace(/,/g, '');
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(numCandidate)) {
    const n = Number(numCandidate);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function extractTable(table) {
  const tableName = sanitizeId(table.dataset.tableName || table.id || 'data_table');
  const ths = Array.from(table.querySelectorAll('thead tr th, thead tr td'));
  const trs = Array.from(table.querySelectorAll('tbody tr'));
  const seen = new Map();
  const unique = (base) => {
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}_${n + 1}`;
  };

  const columns = ths.length
    ? ths.map((th, i) => ({
        name: unique(sanitizeId(th.dataset.column || th.textContent, i)),
        label: (th.textContent || '').trim() || `Column ${i + 1}`,
      }))
    : trs[0]
      ? Array.from(trs[0].querySelectorAll('td, th')).map((_, i) => ({
          name: unique(`column${i + 1}`),
          label: `column${i + 1}`,
        }))
      : [];

  const rows = trs.map((tr) => {
    const cells = Array.from(tr.querySelectorAll('td, th'));
    const obj = {};
    columns.forEach((col, i) => {
      const cell = cells[i];
      obj[col.name] = cell ? parseCell(cell.dataset.value ?? cell.textContent) : null;
    });
    return obj;
  });

  return { tableName, columns, rows };
}

function rewriteSQL(rawSql, tableName) {
  const trimmed = String(rawSql || '').trim().replace(/;+\s*$/, '');
  const quoted = quoteId(tableName);
  if (!trimmed) return `SELECT * FROM ${quoted}`;
  if (/^(WHERE|ORDER\s+BY|GROUP\s+BY|LIMIT|HAVING)\b/i.test(trimmed)) {
    return `SELECT * FROM ${quoted} ${trimmed}`;
  }
  return trimmed.replace(/\b(FROM|JOIN)(\s+)(table)(?=\s|$|,|\)|;)/gi, (_, kw, sp) => `${kw}${sp}${quoted}`);
}

function renderRows(table, arrowTable, maxRows = 500) {
  const fields = arrowTable.schema.fields;
  const thead = table.querySelector('thead') || table.appendChild(document.createElement('thead'));
  thead.textContent = '';
  const headRow = document.createElement('tr');
  fields.forEach((f) => {
    const th = document.createElement('th');
    th.textContent = f.name;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  const tbody = table.querySelector('tbody') || table.appendChild(document.createElement('tbody'));
  tbody.textContent = '';
  if (arrowTable.numRows === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = Math.max(1, fields.length);
    td.textContent = 'No rows matched your SQL query.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  const limit = Math.min(arrowTable.numRows, maxRows);
  for (let r = 0; r < limit; r++) {
    const tr = document.createElement('tr');
    for (let c = 0; c < fields.length; c++) {
      const val = arrowTable.getChildAt(c)?.get(r);
      const td = document.createElement('td');
      if (val === null || val === undefined) {
        td.textContent = 'null';
        td.style.color = '#94a3b8';
        td.style.fontStyle = 'italic';
      } else {
        td.textContent = String(val);
      }
      tr.appendChild(td);
    }
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
}

function pearsonJS(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

function buildInsights(columns, rows) {
  const numeric = [];
  for (const c of columns) {
    const vals = rows.map((r) => r[c.name]).filter((v) => v !== null && v !== undefined);
    if (vals.length >= 3 && vals.every((v) => typeof v === 'number')) numeric.push(c.name);
  }
  const out = [];
  for (let i = 0; i < numeric.length; i++) {
    for (let j = i + 1; j < numeric.length; j++) {
      const a = numeric[i], b = numeric[j];
      const xs = [], ys = [];
      for (const r of rows) {
        const x = r[a], y = r[b];
        if (typeof x === 'number' && typeof y === 'number') { xs.push(x); ys.push(y); }
      }
      const rv = pearsonJS(xs, ys);
      if (rv === null || !Number.isFinite(rv) || Math.abs(rv) < 0.45) continue;
      const dir = rv < 0 ? 'inverse' : 'positive';
      const word = Math.abs(rv) >= 0.75 ? 'Strong' : 'Moderate';
      out.push({
        r: rv, a, b,
        title: `${a} \u2194 ${b}`,
        summary: `${word} ${dir} linear relationship (n=${xs.length})`,
        evidence: `r = ${rv.toFixed(2)}`,
        sql: `SELECT ${a}, ${b} FROM table WHERE ${a} IS NOT NULL AND ${b} IS NOT NULL ORDER BY ${a} DESC`,
      });
    }
  }
  out.sort((p, q) => Math.abs(q.r) - Math.abs(p.r));
  return out;
}

function attachAutocomplete(input, columns) {
  const box = document.createElement('div');
  box.className = 'qt-suggest';
  box.hidden = true;
  Object.assign(box.style, {
    position: 'absolute', zIndex: '50', background: '#fff', border: '1px solid #cbd5e1',
    borderRadius: '6px', boxShadow: '0 4px 12px rgba(0,0,0,.15)', fontSize: '12px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', maxHeight: '220px',
    overflowY: 'auto', padding: '2px 0',
  });
  document.body.appendChild(box);

  const keywords = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT',
    'AND', 'OR', 'IS NULL', 'IS NOT NULL', 'LIKE', 'ILIKE', 'COUNT(*)', 'AVG(', 'SUM(',
    'MIN(', 'MAX(', 'ASC', 'DESC'];
  const colNames = columns.map((c) => c.name);
  let items = [];
  let active = -1;

  const close = () => { box.hidden = true; items = []; active = -1; };
  const choose = (idx) => {
    const it = items[idx];
    if (!it) return;
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos);
    const m = before.match(/[A-Za-z0-9_]+$/);
    const start = m ? pos - m[0].length : pos;
    const after = input.value.slice(pos);
    const tail = (/^[A-Za-z0-9_]*/.exec(after) || [''])[0];
    input.value = before.slice(0, start) + it.value + after.slice(tail.length);
    const np = start + it.value.length;
    input.setSelectionRange(np, np);
    close();
    input.focus();
  };
  const render = () => {
    box.textContent = '';
    items.forEach((it, i) => {
      const d = document.createElement('div');
      d.textContent = it.value + (it.kind === 'col' ? '   column' : '   keyword');
      d.style.padding = '3px 8px';
      d.style.cursor = 'pointer';
      d.style.whiteSpace = 'pre';
      d.style.color = it.kind === 'col' ? '#1e3a8a' : '#475569';
      if (i === active) d.style.background = '#dbeafe';
      d.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
      box.appendChild(d);
    });
    box.hidden = false;
  };
  const refresh = () => {
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos);
    if (((before.match(/'/g) || []).length % 2) === 1) return close();
    const tm = before.match(/[A-Za-z0-9_]+$/);
    if (!tm) return close();
    const needle = tm[0].toLowerCase();
    const seen = new Set();
    const out = [];
    for (const c of colNames) {
      if (c.toLowerCase().startsWith(needle) && !seen.has(c)) { seen.add(c); out.push({ value: c, kind: 'col' }); }
    }
    for (const k of keywords) {
      if (k.toLowerCase().startsWith(needle) && !seen.has(k.toLowerCase())) { seen.add(k.toLowerCase()); out.push({ value: k, kind: 'kw' }); }
    }
    items = out.slice(0, 8);
    active = -1;
    if (!items.length) return close();
    const r = input.getBoundingClientRect();
    box.style.left = (window.scrollX + r.left) + 'px';
    box.style.top = (window.scrollY + r.bottom + 2) + 'px';
    box.style.width = r.width + 'px';
    render();
  };

  input.addEventListener('input', refresh);
  input.addEventListener('keydown', (e) => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % items.length; render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + items.length) % items.length; render(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(active >= 0 ? active : 0); }
    else if (e.key === 'Escape') { close(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

const CHART_COLORS = ['#2563eb', '#d62728', '#2ca02c', '#9467bd', '#ff7f0e', '#17becf'];

function drawChart(table, result) {
  if (result.numRows === 0) return;
  const fields = result.schema.fields;
  const cols = [];
  for (let c = 0; c < fields.length; c++) {
    let isNum = false;
    for (let r = 0; r < Math.min(result.numRows, 200); r++) {
      if (typeof result.getChildAt(c)?.get(r) === 'number') { isNum = true; break; }
    }
    if (isNum) cols.push({ i: c, name: fields[c].name });
  }
  if (!cols.length) return;

  const host = table.parentNode || document.body;
  let canvas = host.querySelector('canvas.qt-chart');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'qt-chart';
    canvas.style.cssText = 'display:block;width:100%;max-width:1100px;height:300px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin:.6rem 0;';
    host.insertBefore(canvas, table.nextSibling);
  }
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  ctx.clearRect(0, 0, W, H);

  const series = cols.map((c, k) => {
    const vals = [];
    for (let i = 0; i < result.numRows; i++) {
      const v = result.getChildAt(c.i)?.get(i);
      vals.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
    }
    return { name: c.name, vals, color: CHART_COLORS[k % CHART_COLORS.length] };
  });

  const all = series.flatMap(s => s.vals).filter(v => v !== null);
  if (!all.length) return;
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi === lo) { hi += 1; lo -= 1; }
  const padL = 54, padR = 16, padT = 16, padB = 40;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  ctx.strokeStyle = '#e5e7eb'; ctx.fillStyle = '#6b7280';
  ctx.font = '11px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText((hi - (hi - lo) * i / 4).toFixed(1), 4, y + 4);
  }
  const n = result.numRows;
  for (let i = 0; i <= 4; i++) {
    const x = padL + plotW * (i / 4);
    ctx.fillText(String(Math.round((n - 1) * i / 4)), x - 6, H - padB + 16);
  }
  ctx.fillText('row #', W - 44, H - padB + 16);

  for (const s of series) {
    ctx.beginPath();
    let started = false;
    s.vals.forEach((v, i) => {
      if (v === null) { started = false; return; }
      const x = padL + plotW * (n > 1 ? i / (n - 1) : 0.5);
      const y = padT + plotH * (1 - (v - lo) / (hi - lo));
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = s.color; ctx.lineWidth = 1.8; ctx.stroke();
  }

  let lx = padL + 6;
  series.forEach((s) => {
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, padT + 2, 10, 10);
    ctx.fillStyle = '#374151';
    ctx.fillText(s.name, lx + 14, padT + 11);
    lx += 22 + ctx.measureText(s.name).width;
  });
}

function fftRadix2(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j], ui = im[i + j];
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

function drawSpectrum(table, result) {
  if (result.numRows < 4) return;
  const fields = result.schema.fields;
  const cols = [];
  for (let c = 0; c < fields.length; c++) {
    for (let r = 0; r < Math.min(result.numRows, 200); r++) {
      if (typeof result.getChildAt(c)?.get(r) === 'number') { cols.push({ i: c, name: fields[c].name }); break; }
    }
  }
  if (!cols.length) return;

  const host = table.parentNode || document.body;
  let canvas = host.querySelector('canvas.qt-spectrum');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'qt-spectrum';
    canvas.style.cssText = 'display:block;width:100%;max-width:1100px;height:260px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin:.6rem 0;';
    const prev = host.querySelector('canvas.qt-chart') || table;
    host.insertBefore(canvas, prev.nextSibling);
  }
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  ctx.clearRect(0, 0, W, H);

  const n = result.numRows;
  let N = 1; while (N < n) N <<= 1;

  // periodogram: detrend (linear) -> Hann window -> |X|^2/(N*U) -> dB
  const spectra = cols.map((c, k) => {
    const raw = [];
    for (let i = 0; i < n; i++) {
      const v = result.getChildAt(c.i)?.get(i);
      raw.push(typeof v === 'number' && Number.isFinite(v) ? v : 0);
    }
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += i; sy += raw[i]; sxx += i * i; sxy += i * raw[i]; }
    const den = n * sxx - sx * sx;
    const slope = den ? (n * sxy - sx * sy) / den : 0;
    const icept = (sy - slope * sx) / n;
    let U = 0;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
      U += w * w;
      re[i] = (raw[i] - (slope * i + icept)) * w;
    }
    fftRadix2(re, im);
    const half = N >> 1;
    const p = new Float64Array(half);
    let pMax = -Infinity;
    for (let i = 1; i < half; i++) {
      const mag2 = re[i] * re[i] + im[i] * im[i];
      const db = 10 * Math.log10(mag2 / (N * U) + 1e-20);
      p[i] = db;
      if (db > pMax) pMax = db;
    }
    return { name: c.name, p, pMax, color: CHART_COLORS[k % CHART_COLORS.length] };
  });

  const floor = -90;
  const padL = 54, padR = 16, padT = 16, padB = 40;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  ctx.strokeStyle = '#e5e7eb'; ctx.fillStyle = '#6b7280'; ctx.font = '11px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText((0 + (i / 4) * floor).toFixed(0) + ' dB', 2, y + 4);
  }
  const half = N >> 1;
  for (let i = 0; i <= 4; i++) {
    const x = padL + plotW * (i / 4);
    ctx.fillText((0.5 * i / 4).toFixed(3), x - 12, H - padB + 16);
  }
  ctx.fillText('frequency (cycles/sample)', W - 170, H - padB + 16);

  for (const s of spectra) {
    ctx.beginPath();
    for (let i = 1; i < half; i++) {
      const x = padL + plotW * (i / (half - 1));
      const y = padT + plotH * (1 - Math.min(1, Math.max(0, (s.p[i] - floor) / (0 - floor))));
      i === 1 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = s.color; ctx.lineWidth = 1.5; ctx.stroke();
  }
  let lx = padL + 6;
  spectra.forEach((s) => {
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, padT + 2, 10, 10);
    ctx.fillStyle = '#374151';
    ctx.fillText(s.name, lx + 14, padT + 11);
    lx += 22 + ctx.measureText(s.name).width;
  });
  ctx.fillStyle = '#6b7280';
  ctx.fillText('periodogram: detrended + Hann · |X|²/(N·U) · dB · N=' + N, padL + 6, H - padB + 32);
}

function numericColumnsOf(result) {
  const out = [];
  const fields = result.schema.fields;
  for (let c = 0; c < fields.length; c++) {
    let isNum = false;
    for (let r = 0; r < Math.min(result.numRows, 200); r++) {
      if (typeof result.getChildAt(c)?.get(r) === 'number') { isNum = true; break; }
    }
    if (isNum) out.push(c);
  }
  return out;
}

function medianOf(arr) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function singlePlotEligible(result) {
  if (result.numRows === 0 || result.numRows > 5) return false;
  const cols = numericColumnsOf(result);
  if (!cols.length) return false;
  const ceilings = [], medians = [], allVals = [];
  for (const c of cols) {
    const vals = [];
    for (let r = 0; r < result.numRows; r++) {
      const v = result.getChildAt(c)?.get(r);
      if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
    }
    if (!vals.length) return false;
    ceilings.push(Math.max(...vals));
    medians.push(medianOf(vals));
    allVals.push(...vals);
  }
  const avgCeil = ceilings.reduce((a, b) => a + b, 0) / ceilings.length;
  const medAll = medianOf(allVals);
  const threshold = Math.abs(avgCeil - medAll);
  return ceilings.every((c, i) => Math.abs(c - medians[i]) <= threshold);
}

function drawSinglePlot(table, result) {
  const cols = numericColumnsOf(result);
  const pts = [];
  for (let r = 0; r < result.numRows; r++) {
    for (const c of cols) {
      const v = result.getChildAt(c)?.get(r);
      if (typeof v === 'number' && Number.isFinite(v)) pts.push({ row: r + 1, v });
    }
  }
  if (pts.length < 2) return;
  const host = table.parentNode || document.body;
  let canvas = host.querySelector('canvas.qt-single');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'qt-single';
    canvas.style.cssText = 'display:block;width:100%;max-width:1100px;height:260px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin:.6rem 0;';
    host.insertBefore(canvas, table.nextSibling);
  }
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  ctx.clearRect(0, 0, W, H);

  const vals = pts.map(p => p.v);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi === lo) { hi += 1; lo -= 1; }
  const padL = 54, padR = 16, padT = 16, padB = 40;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  ctx.strokeStyle = '#e5e7eb'; ctx.fillStyle = '#6b7280'; ctx.font = '11px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText((hi - (hi - lo) * i / 4).toFixed(1), 4, y + 4);
  }
  const n = pts.length;
  for (let i = 0; i <= 4; i++) {
    const x = padL + plotW * (i / 4);
    ctx.fillText(String(Math.round(1 + (result.numRows - 1) * i / 4)), x - 4, H - padB + 16);
  }
  ctx.fillText('row #', W - 44, H - padB + 16);
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = padL + plotW * (i / (n - 1));
    const y = padT + plotH * (1 - (p.v - lo) / (hi - lo));
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2; ctx.stroke();
  pts.forEach((p, i) => {
    const x = padL + plotW * (i / (n - 1));
    const y = padT + plotH * (1 - (p.v - lo) / (hi - lo));
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = '#2563eb'; ctx.fill();
  });
  ctx.fillStyle = '#6b7280';
  ctx.fillText('value vs row # (ceiling/median-consistent small result)', padL + 6, H - padB + 32);
}

const QT_ROW_H = 22;

function buildBackgroundCandidates(columns, rows) {
  const out = [];
  const seen = new Set();
  const push = (sql) => { const k = sql.replace(/\s+/g, ' ').trim(); if (!seen.has(k)) { seen.add(k); out.push(sql); } };
  const numCols = [], catCols = [], nullCols = [];
  for (const c of columns) {
    const vals = rows.map((r) => r[c.name]).filter((v) => v !== null && v !== undefined);
    if (!vals.length) { nullCols.push(c.name); continue; }
    if (vals.every((v) => typeof v === 'number')) numCols.push(c.name);
    else {
      const d = new Set(vals.map(String)).size;
      if (d >= 2 && d <= 25) catCols.push({ name: c.name, distinct: d });
    }
    if (vals.length < rows.length) nullCols.push(c.name);
  }
  // null / present filters
  for (const c of nullCols.slice(0, 3)) {
    push(`SELECT * FROM table WHERE ${c} IS NULL`);
    push(`SELECT * FROM table WHERE ${c} IS NOT NULL`);
  }
  // categorical group aggregates
  for (const c of catCols.slice(0, 3)) {
    const n = numCols[0];
    push(n
      ? `SELECT ${c.name}, count(*) AS n, round(avg(${n}), 2) AS avg_${n} FROM table GROUP BY 1 ORDER BY n DESC`
      : `SELECT ${c.name}, count(*) AS n FROM table GROUP BY 1 ORDER BY n DESC`);
  }
  // numeric summaries / top n
  for (const c of numCols.slice(0, 3)) {
    push(`SELECT min(${c}) AS min_${c}, max(${c}) AS max_${c}, round(avg(${c}), 2) AS avg_${c} FROM table`);
    push(`SELECT * FROM table ORDER BY ${c} DESC LIMIT 5`);
  }
  return out.slice(0, 12);
}

function renderBackgroundPanel(wrapper, columns, rows, input, form) {
  const run = () => {
    const cands = buildBackgroundCandidates(columns, rows);
    if (!cands.length) return;
    const box = document.createElement('div');
    box.className = 'qt-bgq';
    box.style.cssText = 'margin:.35rem 0;display:flex;flex-direction:column;gap:.25rem;font-size:.78rem;';
    const head = document.createElement('div');
    head.textContent = 'Background query builder — suggested queries:';
    head.style.color = '#6b7280';
    box.appendChild(head);
    cands.forEach((sql) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = sql;
      b.style.cssText = 'text-align:left;font:inherit;font-family:ui-monospace,monospace;padding:.25rem .45rem;border:1px solid #e5e7eb;border-radius:6px;background:#f8fafc;cursor:pointer;color:#1e3a8a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      b.addEventListener('click', () => { input.value = sql; if (form) form.requestSubmit(); });
      box.appendChild(b);
    });
    wrapper.appendChild(box);
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
  else setTimeout(run, 250);
}

function computeLombScargleJS(ts, ys, maxFreqs = 96) {
  const n = ts.length;
  if (n < 6) return null;
  const t0 = ts[0];
  const tt = ts.map((v) => v - t0);
  const span = tt[n - 1] - tt[0];
  if (span <= 1e-12) return null;

  const diffs = [];
  for (let i = 1; i < n; i++) { const d = tt[i] - tt[i - 1]; if (d > 1e-12) diffs.push(d); }
  if (diffs.length < 2) return null;
  diffs.sort((a, b) => a - b);
  const medianStep = diffs[diffs.length >> 1];

  const mean = ys.reduce((a, b) => a + b, 0) / n;
  // linear detrend
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += tt[i]; sy += ys[i]; sxx += tt[i] * tt[i]; sxy += tt[i] * ys[i]; }
  const den = n * sxx - sx * sx;
  const slope = den ? (n * sxy - sx * sy) / den : 0;
  const icept = (sy - slope * sx) / n;
  const centred = ys.map((y, i) => (y - (slope * tt[i] + icept)));
  let variance = 0;
  for (let i = 0; i < n; i++) variance += centred[i] * centred[i];
  variance /= n;
  if (variance <= 1e-12) return null;

  const fMin = 1 / span;
  const fMax = Math.max(fMin * 2, 0.5 / medianStep);
  const numFreqs = Math.min(maxFreqs, Math.max(24, n * 2));
  const fStep = (fMax - fMin) / (numFreqs - 1);
  const spectrum = [];
  let peakIdx = 0;
  for (let k = 0; k < numFreqs; k++) {
    const freq = fMin + k * fStep;
    const omega = 2 * Math.PI * freq;
    let sS = 0, cC = 0;
    for (let i = 0; i < n; i++) { const a = 2 * omega * tt[i]; sS += Math.sin(a); cC += Math.cos(a); }
    const tau = Math.atan2(sS, cC) / (2 * omega);
    let yc = 0, ys2 = 0, cc = 0, ss = 0;
    for (let i = 0; i < n; i++) {
      const ang = omega * (tt[i] - tau), c = Math.cos(ang), s = Math.sin(ang);
      yc += centred[i] * c; ys2 += centred[i] * s; cc += c * c; ss += s * s;
    }
    const power = 0.5 * ((cc > 1e-12 ? (yc * yc) / cc : 0) + (ss > 1e-12 ? (ys2 * ys2) / ss : 0)) / variance;
    const normPower = Math.max(0, Math.min(1, (2 * power) / n));
    spectrum.push({ frequency: freq, period: 1 / freq, power, normPower });
    if (power > spectrum[peakIdx].power) peakIdx = k;
  }
  const peak = spectrum[peakIdx];
  return { spectrum, peak, n, span, medianStep };
}

function drawLombScargle(table, result) {
  const fields = result.schema.fields;
  const numCols = [];
  for (let c = 0; c < fields.length; c++) {
    let ok = false;
    for (let r = 0; r < Math.min(result.numRows, 200); r++) if (typeof result.getChildAt(c)?.get(r) === 'number') { ok = true; break; }
    if (ok) numCols.push(c);
  }
  if (numCols.length < 2 || result.numRows < 8) return;

  // choose the axis: a numeric column that is monotonic (a time/sequence axis)
  let axisCol = null;
  for (const c of numCols) {
    let monotonic = true, prev = -Infinity, count = 0;
    for (let r = 0; r < result.numRows; r++) {
      const v = result.getChildAt(c)?.get(r);
      if (typeof v !== 'number') continue;
      if (v < prev) monotonic = false;
      prev = v; count++;
    }
    if (monotonic && count > 4) { axisCol = c; break; }
  }
  if (axisCol === null) return;

  const ts = [], rowsForSignal = [];
  for (let r = 0; r < result.numRows; r++) {
    const v = result.getChildAt(axisCol)?.get(r);
    if (typeof v === 'number') { ts.push(v); rowsForSignal.push(r); }
  }
  if (ts.length < 8) return;

  const signals = numCols.filter((c) => c !== axisCol).slice(0, 2);
  const reports = [];
  for (const c of signals) {
    const ys = [];
    for (const r of rowsForSignal) {
      const v = result.getChildAt(c)?.get(r);
      ys.push(typeof v === 'number' ? v : 0);
    }
    const ls = computeLombScargleJS(ts, ys);
    if (ls) reports.push({ name: fields[c].name, ...ls });
  }
  if (!reports.length) return;

  const host = table.parentNode || document.body;
  let canvas = host.querySelector('canvas.qt-lomb');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'qt-lomb';
    canvas.style.cssText = 'display:block;width:100%;max-width:1100px;height:240px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin:.6rem 0;';
    const prev = host.querySelector('canvas.qt-spectrum') || host.querySelector('canvas.qt-chart') || table;
    host.insertBefore(canvas, prev.nextSibling);
  }
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  ctx.clearRect(0, 0, W, H);
  const padL = 54, padR = 16, padT = 16, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  let maxP = 0;
  reports.forEach((rep) => rep.spectrum.forEach((p) => { if (p.power > maxP) maxP = p.power; }));
  if (!(maxP > 0)) return;
  ctx.strokeStyle = '#e5e7eb'; ctx.fillStyle = '#6b7280'; ctx.font = '11px ui-monospace, monospace';
  for (let i = 0; i <= 3; i++) {
    const y = padT + plotH * (i / 3);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText((maxP * (1 - i / 3)).toFixed(1), 4, y + 4);
  }
  reports.forEach((rep, k) => {
    ctx.beginPath();
    rep.spectrum.forEach((p, i) => {
      const x = padL + plotW * (i / (rep.spectrum.length - 1));
      const y = padT + plotH * (1 - p.power / maxP);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = CHART_COLORS[k % CHART_COLORS.length]; ctx.lineWidth = 1.6; ctx.stroke();
    // peak marker
    const pi = rep.spectrum.indexOf(rep.peak);
    const px = padL + plotW * (pi / (rep.spectrum.length - 1));
    ctx.beginPath(); ctx.arc(px, padT + plotH * (1 - rep.peak.power / maxP), 3, 0, 6.3);
    ctx.fillStyle = CHART_COLORS[k % CHART_COLORS.length]; ctx.fill();
    ctx.fillStyle = '#374151';
    ctx.fillText(rep.name + ' peak ' + (rep.peak.period).toPrecision(3) + ' units', padL + 8 + k * 220, padT + 14);
  });
  ctx.fillStyle = '#6b7280';
  ctx.fillText('Lomb-Scargle periodogram (irregular sampling)', padL + 6, H - 10);
}

function drawScatterChart(table, rows, xName, yName) {
  const pts = [];
  for (const r of rows) {
    const x = r[xName], y = r[yName];
    if (typeof x === 'number' && typeof y === 'number') pts.push([x, y]);
  }
  if (pts.length < 2) return;
  const host = table.parentNode || document.body;
  let canvas = host.querySelector('canvas.qt-scatter');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'qt-scatter';
    canvas.style.cssText = 'display:block;width:100%;max-width:1100px;height:300px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin:.6rem 0;';
    host.insertBefore(canvas, table.nextSibling);
  }
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = r.width, H = r.height;
  ctx.clearRect(0, 0, W, H);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (x1 === x0) { x1 += 1; x0 -= 1; }
  if (y1 === y0) { y1 += 1; y0 -= 1; }
  const padL = 54, padR = 16, padT = 16, padB = 38;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const px = (x) => padL + plotW * ((x - x0) / (x1 - x0));
  const py = (y) => padT + plotH * (1 - (y - y0) / (y1 - y0));
  ctx.strokeStyle = '#e5e7eb'; ctx.fillStyle = '#6b7280'; ctx.font = '11px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText((y1 - (y1 - y0) * i / 4).toFixed(1), 4, y + 4);
  }
  for (let i = 0; i <= 4; i++) {
    const x = padL + plotW * (i / 4);
    ctx.fillText((x0 + (x1 - x0) * i / 4).toFixed(1), x - 12, H - padB + 16);
  }
  ctx.fillText(yName + ' vs ' + xName, padL + 4, padT + 12);
  // least squares line
  const n = pts.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const slope = sxx ? sxy / sxx : 0;
  const icept = my - slope * mx;
  ctx.strokeStyle = '#94a3b8'; ctx.setLineDash([4, 4]); ctx.beginPath();
  ctx.moveTo(px(x0), py(slope * x0 + icept)); ctx.lineTo(px(x1), py(slope * x1 + icept)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#2563eb';
  for (const [a, b] of pts) { ctx.beginPath(); ctx.arc(px(a), py(b), 2.5, 0, 6.3); ctx.fill(); }
}

function renderRowsDiv(table, arrowTable) {
  const fields = arrowTable.schema.fields;
  const host = table.parentNode || document.body;
  let grid = host.querySelector('.qt-grid');
  if (!grid) {
    grid = document.createElement('div');
    grid.className = 'qt-grid';
    grid.style.cssText = 'display:block;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden;font-size:.8rem;background:#fff;';
    table.style.display = 'none';
    host.insertBefore(grid, table.nextSibling);
  }
  grid.textContent = '';
  const ncol = Math.max(1, fields.length);
  const tpl = `repeat(${ncol}, minmax(60px, 1fr))`;
  const cellCss = 'padding:.2rem .45rem;border-right:1px solid #eef2f7;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;';

  const head = document.createElement('div');
  head.style.cssText = `display:grid;grid-template-columns:${tpl};background:#f1f5f9;font-weight:600;`;
  fields.forEach((f) => {
    const c = document.createElement('div');
    c.textContent = f.name;
    c.style.cssText = cellCss + 'border-bottom:1px solid #e5e7eb;';
    head.appendChild(c);
  });
  grid.appendChild(head);

  const body = document.createElement('div');
  body.className = 'qt-vbody';
  body.style.cssText = 'overflow:auto;max-height:70vh;position:relative;';
  const canvas = document.createElement('div');
  canvas.style.cssText = `position:relative;height:${Math.max(1, arrowTable.numRows) * QT_ROW_H}px;`;
  body.appendChild(canvas);
  grid.appendChild(body);

  if (arrowTable.numRows === 0) {
    const empty = document.createElement('div');
    empty.textContent = 'No rows matched your SQL query.';
    empty.style.cssText = 'padding:.5rem .6rem;color:#6b7280;';
    canvas.style.height = '0px';
    body.appendChild(empty);
    return grid;
  }

  let lastStart = -1;
  const renderWindow = () => {
    const start = Math.max(0, Math.floor(body.scrollTop / QT_ROW_H) - 2);
    if (start === lastStart) return;
    lastStart = start;
    const visible = Math.ceil((body.clientHeight || 500) / QT_ROW_H) + 6;
    const end = Math.min(arrowTable.numRows, start + visible);
    canvas.textContent = '';
    for (let r = start; r < end; r++) {
      const row = document.createElement('div');
      row.style.cssText = `position:absolute;top:${r * QT_ROW_H}px;left:0;right:0;height:${QT_ROW_H}px;display:grid;grid-template-columns:${tpl};line-height:${QT_ROW_H}px;border-bottom:1px solid #f1f5f9;`;
      for (let c = 0; c < fields.length; c++) {
        const v = arrowTable.getChildAt(c)?.get(r);
        const cell = document.createElement('div');
        if (v === null || v === undefined) {
          cell.textContent = 'null';
          cell.style.color = '#94a3b8';
          cell.style.fontStyle = 'italic';
        } else cell.textContent = String(v);
        cell.style.cssText += cellCss;
        row.appendChild(cell);
      }
      canvas.appendChild(row);
    }
  };
  body.addEventListener('scroll', renderWindow);
  requestAnimationFrame(renderWindow);
  return grid;
}

export async function attachQueryTable(table) {
  if (table.dataset.qtReady === 'true') return;
  const { db, conn } = await getDuckDB();
  const { tableName, columns, rows } = extractTable(table);
  const maxRows = Number(table.dataset.pageSize) || 500;
  const quoted = quoteId(tableName);

  if (rows.length > 0) {
    const file = `__qt_${tableName}_${Date.now()}.json`;
    await db.registerFileText(file, JSON.stringify(rows));
    await conn.query(`CREATE OR REPLACE TABLE ${quoted} AS SELECT * FROM read_json_auto('${file}', sample_size=-1)`);
    await db.dropFile(file);
  } else {
    const cols = columns.map((c) => `${quoteId(c.name)} VARCHAR`).join(', ');
    await conn.query(`CREATE OR REPLACE TABLE ${quoted} (${cols || 'value VARCHAR'})`);
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'qt-omnibox-wrapper';
  const form = document.createElement('form');
  form.className = 'qt-omnibox-bar';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'qt-omnibox-input';
  input.value = 'SELECT * FROM table';
  input.placeholder = table.dataset.placeholder || 'SELECT * FROM table WHERE ...';

  const runBtn = document.createElement('button');
  runBtn.type = 'submit';
  runBtn.className = 'qt-omnibox-btn qt-omnibox-btn-primary';
  runBtn.textContent = 'Run SQL';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'qt-omnibox-btn qt-omnibox-btn-secondary';
  resetBtn.textContent = 'Reset';

  const csvBtn = document.createElement('button');
  csvBtn.type = 'button';
  csvBtn.className = 'qt-omnibox-btn qt-omnibox-btn-secondary';
  csvBtn.textContent = 'CSV';

  const meta = document.createElement('div');
  meta.className = 'qt-omnibox-meta';
  meta.textContent = `${tableName} · ${rows.length} rows ready`;

  const errorBox = document.createElement('div');
  errorBox.className = 'qt-omnibox-error';
  errorBox.hidden = true;

  form.append(input, runBtn, resetBtn, csvBtn);
  wrapper.append(form, meta, errorBox);

  const insights = buildInsights(columns, rows);
  if (insights.length) {
    const iBox = document.createElement('div');
    iBox.className = 'qt-insights';
    iBox.style.cssText = 'margin:.4rem 0;display:flex;flex-direction:column;gap:.3rem;font-size:.78rem;';
    const head = document.createElement('div');
    head.textContent = 'Correlations found in this table (click to load the query into the omnibox):';
    head.style.color = '#6b7280';
    iBox.appendChild(head);
    insights.slice(0, 6).forEach((ins) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qt-insight';
      b.textContent = ins.title + ' — ' + ins.summary + ' (' + ins.evidence + ')';
      b.style.cssText = 'text-align:left;font:inherit;padding:.3rem .5rem;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer;color:#1e3a8a;';
      b.addEventListener('click', () => { input.value = ins.sql; input.focus(); run(input.value); });
      const sb = document.createElement('button');
      sb.type = 'button';
      sb.className = 'qt-insight-scatter';
      sb.textContent = '⤢ scatter';
      sb.style.cssText = 'font:inherit;padding:.3rem .5rem;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;cursor:pointer;color:#1e3a8a;';
      sb.addEventListener('click', () => drawScatterChart(table, rows, ins.a, ins.b));
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:.35rem;align-items:stretch;';
      b.style.flex = '1';
      row.appendChild(b); row.appendChild(sb);
      iBox.appendChild(row);
    });
    wrapper.append(iBox);
  }
  table.parentNode?.insertBefore(wrapper, table);
  attachAutocomplete(input, columns);

  let lastResult = null;

  const run = async (sql) => {
    errorBox.hidden = true;
    try {
      const start = performance.now();
      const result = await conn.query(rewriteSQL(sql, tableName));
      const ms = (performance.now() - start).toFixed(1);
      lastResult = result;
      renderRowsDiv(table, result);
      if (table.dataset.chart === 'true') {
        const single = singlePlotEligible(result);
        const host = table.parentNode || document.body;
        host.querySelectorAll('canvas.qt-chart, canvas.qt-spectrum, canvas.qt-single').forEach((c) => {
          const isSingle = c.classList.contains('qt-single');
          c.style.display = (single === isSingle) ? 'block' : 'none';
        });
        if (single) {
          drawSinglePlot(table, result);
        } else {
          drawChart(table, result);
          drawSpectrum(table, result);
          drawLombScargle(table, result);
        }
      }
      meta.textContent = `${tableName} · ${result.numRows} rows · ${ms} ms`;
    } catch (err) {
      errorBox.textContent = err instanceof Error ? err.message : String(err);
      errorBox.hidden = false;
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    run(input.value);
  });
  resetBtn.addEventListener('click', () => {
    input.value = 'SELECT * FROM table';
    run(input.value);
  });
  csvBtn.addEventListener('click', () => {
    if (!lastResult) return;
    const fields = lastResult.schema.fields.map((f) => f.name);
    const esc = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [fields.map(esc).join(',')];
    for (let r = 0; r < lastResult.numRows; r++) {
      const row = [];
      for (let c = 0; c < fields.length; c++) row.push(esc(lastResult.getChildAt(c)?.get(r)));
      lines.push(row.join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = tableName + '_result.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  renderBackgroundPanel(wrapper, columns, rows, input, form);
  table.dataset.qtReady = 'true';
  return { tableName, run };
}

export function initQueryTables(root = document) {
  const nodes = root.querySelectorAll('table[data-action="query-table"]');
  return Promise.all(Array.from(nodes).map(attachQueryTable));
}

function parseCSVText(text) {
  const rows = [];
  let row = [], cur = '', q = false;
  const s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length && r.some((c) => c.trim() !== ''));
}

async function attachDroppedFile(file) {
  const name = (file.name || 'dropped').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_]+/g, '_').toLowerCase() || 'dropped';
  let table;
  if (/\.json$/i.test(file.name)) {
    const data = JSON.parse(await file.text());
    const arr = Array.isArray(data) ? data : [data];
    const cols = [...new Set(arr.flatMap((o) => Object.keys(o)))];
    table = document.createElement('table');
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    cols.forEach((c) => { const th = document.createElement('th'); th.dataset.column = c; th.textContent = c; hr.appendChild(th); });
    thead.appendChild(hr); table.appendChild(thead);
    const tbody = document.createElement('tbody');
    arr.forEach((o) => {
      const tr = document.createElement('tr');
      cols.forEach((c) => { const td = document.createElement('td'); const v = o[c]; td.textContent = v === null || v === undefined ? '' : String(v); tr.appendChild(td); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
  } else {
    const rows = parseCSVText(await file.text());
    if (!rows.length) return;
    table = document.createElement('table');
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    rows[0].forEach((c) => { const th = document.createElement('th'); th.textContent = c; hr.appendChild(th); });
    thead.appendChild(hr); table.appendChild(thead);
    const tbody = document.createElement('tbody');
    rows.slice(1).forEach((r) => {
      const tr = document.createElement('tr');
      r.forEach((c) => { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
  }
  table.dataset.action = 'query-table';
  table.dataset.tableName = name;
  document.body.appendChild(table);
  await attachQueryTable(table);
}

if (typeof document !== 'undefined') {
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) attachDroppedFile(f).catch((err) => console.error('drop parse failed', err));
  });
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initQueryTables());
  } else {
    initQueryTables();
  }
}
