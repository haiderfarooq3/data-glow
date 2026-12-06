// data-glow data kit: load a CSV or JSON file from the piece's data/ folder and turn it into one even series of
// periods (months or years): the value per period (a count of rows, or the sum / mean of a column), the running total
// and a rolling sum. Dates may be YYYY, YYYY-MM or YYYY-MM-DD. Nothing is invented: empty periods are 0 and the check
// lists rows it could not read.
//   piece.json "data": { "file": "data/x.csv", "date": "column", "value": "column" (omit = count rows),
//                        "agg": "count" | "sum" | "mean" | "last", "period": "month" | "year",
//                        "start": "1992-01", "end": "2026-12", "window": 12, "filter": { "column": "value" } }
export function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift() || [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i]])));
}
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export const fmtNum = (v) => Math.round(v).toLocaleString('en-US');
export function fmtCompact(v) {
  const a = Math.abs(v);
  if (a >= 1e9) return `${+(v / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `${+(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `${+(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return String(+v.toFixed(a < 10 && a % 1 ? 1 : 0));
}
export const periodLabel = (D, i) => (D.period === 'year' ? String(D.y0 + i) : `${MON[(D.m0 + i) % 12]} ${D.y0 + Math.floor((D.m0 + i) / 12)}`);

export async function loadSeries(PIECE, getText) {
  const S = PIECE.data || {}, issues = [];
  if (!S.file) throw new Error('piece.json needs "data": { "file": "data/....csv", "date": "<column>" }');
  const raw = await getText(`/piece/${S.file}`);
  let rows = /\.json$/i.test(S.file) ? JSON.parse(raw) : parseCSV(raw);
  if (!Array.isArray(rows)) rows = rows.rows || rows.data || [];
  if (S.filter) rows = rows.filter((r) => Object.entries(S.filter).every(([k, v]) => (Array.isArray(v) ? v.map(String).includes(String(r[k])) : String(r[k]) === String(v))));
  const period = S.period || 'month', dateCol = S.date || 'date', valCol = S.value, agg = S.agg || (valCol ? 'sum' : 'count');
  const parse = (d) => { const m = /^(\d{4})(?:-(\d{1,2}))?/.exec(String(d ?? '').trim()); if (!m) return null; return { y: +m[1], m: m[2] ? +m[2] - 1 : 0 }; };
  const parsed = []; let bad = 0;
  for (const r of rows) { const d = parse(r[dateCol]); if (!d || (period === 'month' && !/^\d{4}-\d{1,2}/.test(String(r[dateCol]).trim()))) { bad++; continue; } const v = valCol ? parseFloat(String(r[valCol]).replace(/,/g, '')) : 1; if (!isFinite(v)) { bad++; continue; } parsed.push({ ...d, v }); }
  if (bad) issues.push(`data: ${bad} of ${rows.length} rows had no usable ${dateCol}${valCol ? ` / ${valCol}` : ''} (left out)`);
  if (!parsed.length) throw new Error(`data: no usable rows in ${S.file}`);
  const st = parse(S.start) || parsed.reduce((a, b) => (b.y * 12 + b.m < a.y * 12 + a.m ? b : a)), en = parse(S.end) || parsed.reduce((a, b) => (b.y * 12 + b.m > a.y * 12 + a.m ? b : a));
  const y0 = st.y, m0 = period === 'year' ? 0 : st.m, n = period === 'year' ? en.y - st.y + 1 : (en.y * 12 + en.m) - (st.y * 12 + st.m) + 1;
  const idxOf = (d) => (period === 'year' ? d.y - y0 : (d.y * 12 + d.m) - (y0 * 12 + m0));
  const sum = new Float64Array(n), cnt = new Float64Array(n), last = new Array(n).fill(null); let outside = 0;
  for (const d of parsed) { const i = idxOf(d); if (i < 0 || i >= n) { outside++; continue; } sum[i] += d.v; cnt[i] += 1; last[i] = d.v; }
  if (outside) issues.push(`data: ${outside} rows fall outside ${S.start || 'start'}..${S.end || 'end'} (left out)`);
  const vals = Array.from({ length: n }, (_, i) => (agg === 'count' ? cnt[i] : agg === 'mean' ? (cnt[i] ? sum[i] / cnt[i] : 0) : agg === 'last' ? (last[i] ?? (i ? 0 : 0)) : sum[i]));
  const cum = []; let c = 0; for (const v of vals) { c += v; cum.push(c); }
  const win = S.window || PIECE.window || (period === 'year' ? 1 : 12), roll = vals.map((_, i) => { let s = 0; for (let k = Math.max(0, i - win + 1); k <= i; k++) s += vals[k]; return s; });
  const labels = Array.from({ length: n }, (_, i) => (period === 'year' ? String(y0 + i) : `${y0 + Math.floor((m0 + i) / 12)}-${String(((m0 + i) % 12) + 1).padStart(2, '0')}`));
  const D = {
    n, period, y0, m0, vals, cum, roll, labels, issues, rows: parsed.length,
    index(d, strict) { if (typeof d === 'number') return d; const q = parse(d); if (!q) return NaN; const i = idxOf(q); if (i < 0 || i >= n) return strict ? NaN : Math.max(0, Math.min(n - 1, i)); return i; },
    yearOf(p) { const i = Math.max(0, Math.min(n - 1, Math.floor(p))); return period === 'year' ? y0 + i : y0 + Math.floor((m0 + i) / 12); },
    yearTotal(yr) { let s = 0; for (let i = 0; i < n; i++) if (D.yearOf(i) === yr) s += vals[i]; return s; },
    yearTicks(step) { const a = D.yearOf(0), b = D.yearOf(n - 1), span = b - a, st = step || (span > 60 ? 20 : span > 28 ? 5 : span > 12 ? 2 : 1), outT = []; for (let y = Math.ceil(a / st) * st; y <= b; y += st) if (period === 'year' || D.index(`${y}-01`, true) >= 0) outT.push(y); return outT; },
  };
  return D;
}
