// data-glow runtime: one real data series told as a glowing chart on a near-black screen. A playhead moves through
// the data (keyed to the narrator's words, or evenly for a music-only piece); the line draws itself left to right with
// a glowing tip, the area under it fills with a hatched colour gradient, the y axis rescales smoothly as values grow,
// a big year counter and a running total count up, a serif accent line names the moment, event callouts land on the
// dates where the data really jumps, and a tiny footnote carries the source. Captions follow the voice word by word.
// Deterministic: a frame depends only on t. Exposes window.TIMELINE, renderFrame, textBoxes, renderAudioWav, captionsSrt.
import * as util from './kit/util.js';
import { loadSeries, fmtNum, fmtCompact, periodLabel } from './kit/data.js';

const { clamp, lerp, EASE, RNG } = util;
const QS = new URLSearchParams(location.search);
const get = async (u) => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); };
const getText = async (u) => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.text(); };
const PIECE = await get('/piece/piece.json');
let VOICE = null; try { VOICE = await get('/piece/voice.json'); } catch { VOICE = null; }
const FORMAT = QS.get('format') || (PIECE.formats || ['9:16'])[0];
const [W, H] = FORMAT === '16:9' ? [1920, 1080] : [1080, 1920];
const WIDE = W > H, FPS = PIECE.fps || 30;
let AUDIO = null; try { AUDIO = await import('./kit/audio.js'); } catch (e) { console.warn('audio kit', e.message); }

// fonts (bundled, SIL OFL 1.1): Geist for labels and numbers, Instrument Serif for the accent line and the texture words
for (const [fam, file, desc] of [['DGSans', 'Geist-Variable.ttf', { weight: '100 900' }], ['DGSerif', 'InstrumentSerif-Italic.ttf', { style: 'italic' }], ['DGSerifR', 'InstrumentSerif-Regular.ttf', {}]]) {
  try { const f = new FontFace(fam, `url(/engine/fonts/${file})`, desc); await f.load(); document.fonts.add(f); } catch (e) { console.warn('font', fam, e.message); }
}
await document.fonts.ready;

// ---------- palettes (our own): background, label colour and the gradient the line, area, counter and glow follow ----------
const PALETTES = {
  nova: { bg: '#05060b', haze: '#0c1022', label: '#8fd0ff', title: '#f3f5fa', year: '#eef1f6', text: '#cdd2dc', dim: '#6b7181', faint: '#454a57', stops: ['#8b93a7', '#62b4ff', '#a57cff', '#ff6fb0'] },
  ember: { bg: '#080605', haze: '#1a0f08', label: '#e6bd72', title: '#f6f2ec', year: '#f1ede6', text: '#d6d0c8', dim: '#77716b', faint: '#4a4540', stops: ['#9a9a9f', '#e9c27c', '#ff8d3d', '#ff4d2e'] },
  aurora: { bg: '#040807', haze: '#081a15', label: '#7ff0c8', title: '#f1f7f4', year: '#eef5f1', text: '#cbd8d2', dim: '#68766f', faint: '#41504a', stops: ['#8e9aa3', '#45dcb4', '#a9f060', '#f2f05a'] },
  ice: { bg: '#04070c', haze: '#0a1624', label: '#9fd8ff', title: '#f2f7fc', year: '#eef4fa', text: '#cbd6e2', dim: '#677585', faint: '#405060', stops: ['#8c97a8', '#6cc4ff', '#bfe6ff', '#ffffff'] },
};
const PAL = { ...(PALETTES[PIECE.palette || 'nova'] || PALETTES.nova), ...(PIECE.colors || {}) };
const hex = (c) => { const h = c.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const STOPS = PAL.stops.map(hex), STOPAT = PIECE.gradientAt || STOPS.map((_, i) => i / (STOPS.length - 1));
const colAt = (f) => { f = clamp(f); let i = 0; while (i < STOPAT.length - 2 && f > STOPAT[i + 1]) i++; const k = clamp((f - STOPAT[i]) / Math.max(1e-6, STOPAT[i + 1] - STOPAT[i])); return STOPS[i].map((v, j) => Math.round(lerp(v, STOPS[i + 1][j], k))); };
const rgba = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const lighten = (c, k) => c.map((v) => Math.round(lerp(v, 255, k)));

// ---------- data ----------
const DATA = await loadSeries(PIECE, getText);
const N = DATA.n, ISSUES = [...DATA.issues];
const SHOW = PIECE.show || 'cumulative';
const SER = SHOW === 'cumulative' ? DATA.cum : SHOW === 'rolling' ? DATA.roll : DATA.vals;

// ---------- voice + timeline ----------
if (!VOICE) {
  const sc = await get('/piece/voice/script.json').catch(() => null);
  if (sc?.lines?.length && !PIECE.duration) { let t = sc.lead ?? 0.45; const lines = []; for (const L of sc.lines) { const words = L.text.split(/\s+/).filter(Boolean), d = words.length / 2.9; lines.push({ id: L.id, text: L.text, t0: t, t1: t + d, words: words.map((w, i) => ({ w, t0: t + (i * d) / words.length, t1: t + ((i + 1) * d) / words.length })) }); t += d + (L.after ?? 0.3); } VOICE = { duration: t + (sc.tail ?? 2), lines, estimated: true }; }
}
const DURATION = PIECE.duration || VOICE?.duration || 30;
const FRAMES = Math.ceil(DURATION * FPS);
const norm = (w) => String(w).toLowerCase().replace(/[^a-z0-9']/g, '').replace(/^'+|'+$/g, '');
// when: seconds, 'line', 'line:word', 'line:word:2', 'line:end', 'end', each with an optional +0.3 / -0.2
function when(v) {
  if (typeof v === 'number') return v;
  const m = /^(.*?)([+-]\d+(?:\.\d+)?)?$/.exec(String(v).trim()), key = m[1], off = m[2] ? parseFloat(m[2]) : 0;
  if (key === 'end') return DURATION + off;
  if (key === 'start' || key === '') return off;
  const [lid, word, nth] = key.split(':'), L = VOICE?.lines?.find((l) => l.id === lid);
  if (!L) { ISSUES.push(`timing: no voice line "${lid}"`); return off; }
  if (!word) return L.t0 + off;
  if (word === 'end') return L.t1 + off;
  let seen = 0; const w = L.words.find((x) => norm(x.w) === norm(word) && ++seen === (+nth || 1));
  if (!w) { ISSUES.push(`timing: "${word}" not in line ${lid}`); return L.t0 + off; }
  return w.t0 + off;
}
const DG = { piece: PIECE, data: DATA, voice: VOICE, format: FORMAT, wide: WIDE, W, H, util, keys: [], notes: [], marks: [], sfx: [] };
DG.track = (at, date, o = {}) => DG.keys.push({ at, date, ...o });
DG.hold = (from, to, date) => { DG.keys.push({ at: from, date }); DG.keys.push({ at: to, date }); };
DG.note = (at, text, o = {}) => DG.notes.push({ at, text, ...o });
DG.sound = (at, type, o = {}) => DG.sfx.push({ at, type, ...o });
DG.index = (d) => DATA.index(d);
window.DG = DG;
try { await import('/piece/story.js'); } catch (e) { if (!/404|Failed to fetch/.test(String(e.message))) { ISSUES.push(`story.js: ${e.message}`); console.error(e); } }

// playhead keys (time -> period index), monotone cubic between them; default = the whole range, evenly
const LEAD = PIECE.lead ?? 0.4, HOLD_END = PIECE.holdEnd ?? 2.4;
// date 'end' = the last period; { cut: true } jumps there at once (e.g. show the whole chart during the hook, then cut
// back to the start); between cuts the playhead only moves forward
const dIdx = (d) => (typeof d === 'number' ? d : d === 'end' ? N - 1 : d === 'start' ? 0 : DATA.index(d, true));
let KEYS = DG.keys.map((k) => ({ t: when(k.at), p: dIdx(k.date), cut: !!k.cut })).filter((k) => isFinite(k.t) && isFinite(k.p));
if (!KEYS.length) KEYS = [{ t: LEAD, p: 0 }, { t: Math.max(LEAD + 1, DURATION - HOLD_END), p: N - 1 }];
KEYS.sort((a, b) => a.t - b.t);
const SEGS = []; for (const k of KEYS) { if (!SEGS.length || k.cut) SEGS.push([]); SEGS[SEGS.length - 1].push(k); }
if (SEGS[0][0].t > 0) SEGS[0].unshift({ t: 0, p: SEGS[0][0].p });
const lastSeg = SEGS[SEGS.length - 1]; if (lastSeg[lastSeg.length - 1].t < DURATION) lastSeg.push({ t: DURATION, p: lastSeg[lastSeg.length - 1].p });
for (let s = 0; s < SEGS.length - 1; s++) { const sg = SEGS[s], nx = SEGS[s + 1][0]; if (sg[sg.length - 1].t < nx.t) sg.push({ t: nx.t - 1e-4, p: sg[sg.length - 1].p }); }
for (const sg of SEGS) for (let i = 1; i < sg.length; i++) if (sg[i].p < sg[i - 1].p) { ISSUES.push(`track goes backwards at ${sg[i].t.toFixed(2)}s (use { cut: true } for a jump back)`); sg[i].p = sg[i - 1].p; }
const CUTS = SEGS.slice(1).map((sg) => sg[0].t), T_BUILD = CUTS.length ? CUTS[CUTS.length - 1] : 0;
const mkPchip = (KS) => {
  const n = KS.length, xs = KS.map((k) => k.t), ys = KS.map((k) => k.p), d = [], m = new Array(n).fill(0);
  if (n === 1) return () => ys[0];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  for (let i = 1; i < n - 1; i++) { if (d[i - 1] * d[i] <= 0) m[i] = 0; else { const w1 = 2 * (xs[i + 1] - xs[i]) + (xs[i] - xs[i - 1]), w2 = (xs[i + 1] - xs[i]) + 2 * (xs[i] - xs[i - 1]); m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]); } }
  return (t) => { if (t <= xs[0]) return ys[0]; if (t >= xs[n - 1]) return ys[n - 1]; let i = 0; while (i < n - 2 && t > xs[i + 1]) i++; const h = xs[i + 1] - xs[i], s = (t - xs[i]) / h, s2 = s * s, s3 = s2 * s; return (2 * s3 - 3 * s2 + 1) * ys[i] + (s3 - 2 * s2 + s) * h * m[i] + (-2 * s3 + 3 * s2) * ys[i + 1] + (s3 - s2) * h * m[i + 1]; };
};
const SEGF = SEGS.map((sg) => ({ t0: sg[0].t, f: mkPchip(sg) }));
const playAt = (t) => { t = clamp(t, 0, DURATION); let s = SEGF[0]; for (const q of SEGF) if (q.t0 <= t) s = q; return clamp(s.f(t), 0, N - 1); };
// value of the shown series at a fractional index (steps are drawn as straight rises inside their period)
const serAt = (p) => { const i = Math.floor(p), k = p - i; return i >= N - 1 ? SER[N - 1] : lerp(SER[i], SER[i + 1], k); };
const cumAt = (p) => { const i = Math.floor(p), k = p - i; return i >= N - 1 ? DATA.cum[N - 1] : lerp(DATA.cum[i], DATA.cum[i + 1], k); };

// y axis: precomputed per frame, smoothed, with a short look-ahead so a jump never leaves the plot for long
const HEAD = PIECE.headroom ?? 1.1, YMIN = PIECE.yMin ?? Math.max(1, Math.max(...SER) * 0.02);
const YMAX = new Float64Array(FRAMES + 1);
{
  const look = Math.round((PIECE.lookAhead ?? 0.35) * FPS), maxTo = (p) => { let m = 0; const e = Math.min(N - 1, Math.ceil(p)); for (let i = 0; i <= e; i++) m = Math.max(m, SER[i]); return Math.max(m, serAt(p)); };
  const target = []; for (let f = 0; f <= FRAMES; f++) { const ta = f / FPS, tb = (f + look) / FPS, cross = CUTS.some((c) => c > ta && c <= tb); target.push(Math.max(YMIN, maxTo(playAt(cross ? ta : tb)) * HEAD)); }
  let y = target[0]; const up = PIECE.axisSpeed ?? 0.16, down = 0.04, cutF = new Set(CUTS.map((c) => Math.ceil(c * FPS - 1e-6)));
  for (let f = 0; f <= FRAMES; f++) { const tg = Math.max(YMIN, maxTo(playAt(f / FPS)) * HEAD); if (cutF.has(f)) y = tg; else { const t2 = target[f]; y += (t2 - y) * (t2 > y ? up : down); } YMAX[f] = y; }
}
const yMaxAt = (t) => { const f = clamp(t * FPS, 0, FRAMES), i = Math.floor(f), k = f - i; return lerp(YMAX[i], YMAX[Math.min(FRAMES, i + 1)], k); };

// ---------- layout ----------
const L = WIDE ? {
  colX: 0.065 * W, colW: 0.31 * W, seriesY: 0.15 * H, headY: 0.205 * H, headSize: 40, headMaxW: 0.3 * W,
  yearY: 0.45 * H, yearSize: 118, totalY: 0.605 * H, totalSize: 128, labelSize: 19,
  accDateY: 0.715 * H, accY: 0.765 * H, accSize: 40, accMaxW: 0.3 * W,
  plot: { x0: 0.455 * W, x1: 0.935 * W, y0: 0.11 * H, y1: 0.79 * H }, xLabY: 0.835 * H, tick: 18,
  capX: 0.695 * W, capY: 0.925 * H, capSize: 44, capMaxW: 0.46 * W,
  footX: 0.065 * W, footY: 0.855 * H, footSize: 14, footMaxW: 0.31 * W, footAlign: 'left',
} : {
  colX: 0.5 * W, seriesY: 0.092 * H, headY: 0.121 * H, headSize: 37, headMaxW: 0.88 * W,
  rowY: 0.197 * H, yearSize: 112, totalSize: 112, labelSize: 21,
  accDateY: 0.247 * H, accY: 0.247 * H, accSize: 40, accMaxW: 0.7 * W,
  plot: { x0: 0.135 * W, x1: 0.835 * W, y0: 0.292 * H, y1: 0.648 * H }, xLabY: 0.67 * H, tick: 19,
  capX: 0.5 * W, capY: 0.712 * H, capSize: 58, capMaxW: 0.68 * W,
  footX: 0.5 * W, footY: 0.745 * H, footSize: 15.5, footMaxW: 0.68 * W, footAlign: 'center',
};
Object.assign(L, PIECE.layout?.[FORMAT] || {});
const PL = L.plot, PW = PL.x1 - PL.x0, PH = PL.y1 - PL.y0;
const xOf = (p) => PL.x0 + (p / Math.max(1, N - 1)) * PW;

// ---------- canvases + text helpers ----------
const out = document.getElementById('c'); out.width = W; out.height = H; out.style.width = `${Math.min(W, 540 * W / H)}px`;
const X = out.getContext('2d');
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const GS = 0.5, glowC = mk(Math.ceil(W * GS), Math.ceil(H * GS)), gx = glowC.getContext('2d');
const sans = (wt, px) => `${wt} ${px}px DGSans`, serif = (px) => `italic ${px}px DGSerif`;
function setFont(x, font, track = 0) { x.font = font; x.letterSpacing = `${track}px`; }
function tw(x, s, font, track = 0) { setFont(x, font, track); const w = x.measureText(s).width; return Math.max(0, w - (s.length ? track : 0)); }
// fit a string to a width by shrinking, then wrap into at most maxLines lines
function fitLines(x, text, wt, size, maxW, maxLines = 2, track = 0, minSize = size * 0.75) {
  let px = size; while (px > minSize && tw(x, text, sans(wt, px), track * px) > maxW) px -= 1;
  if (tw(x, text, sans(wt, px), track * px) <= maxW) return { px, lines: [text] };
  return { px, lines: balance(x, text, sans(wt, px), track * px, maxW, maxLines) };
}
// wrap into lines of similar length (no one-word last line): try every split for 2 lines, greedy beyond that
function balance(x, text, font, track, maxW, maxLines = 2) {
  const words = text.split(' '); const W2 = (s) => tw(x, s, font, track);
  if (maxLines >= 2 && words.length > 1) { let best = null; for (let i = 1; i < words.length; i++) { const a = words.slice(0, i).join(' '), b = words.slice(i).join(' '), m = Math.max(W2(a), W2(b)); if (m <= maxW && (!best || m < best.m)) best = { m, lines: [a, b] }; } if (best) return best.lines; }
  const lines = []; let cur = ''; for (const w of words) { const nx = cur ? cur + ' ' + w : w; if (cur && W2(nx) > maxW) { lines.push(cur); cur = w; } else cur = nx; } lines.push(cur); return lines.slice(0, maxLines);
}
// numbers with fixed-width digit cells so counters never wobble; returns the drawn box
function numW(x, s, font) { setFont(x, font); const cell = Math.max(...'0123456789'.split('').map((d) => x.measureText(d).width)); let w = 0; for (const ch of s) w += /\d/.test(ch) ? cell : x.measureText(ch).width; return { w, cell }; }
function drawNum(x, s, xr, yb, font, fill, align = 'right') {
  const { w, cell } = numW(x, s, font); let cx = align === 'right' ? xr - w : align === 'center' ? xr - w / 2 : xr;
  x.fillStyle = fill; x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  for (const ch of s) { const cw = /\d/.test(ch) ? cell : x.measureText(ch).width; x.fillText(ch, cx + cw / 2, yb); cx += cw; }
  x.textAlign = 'left'; return w;
}
let BOXES = []; // text boxes drawn this frame (for the check)
const box = (kind, text, x0, y0, w, h) => { BOXES.push({ kind, text: String(text).slice(0, 48), x: x0, y: y0, w, h }); };

// ---------- static pieces ----------
const fmtV = (v) => (PIECE.valueFormat === 'compact' ? fmtCompact(v) : fmtNum(Math.round(v)));
const COUNTER = { label: ['TOTAL', ''], ...(PIECE.counter || {}) };
const FINAL_TOTAL = fmtNum(Math.round(DATA.cum[N - 1]));
const TEXTURE = (() => { const R = RNG('texture', PIECE.seed || 1), words = PIECE.texture || [], out = []; words.forEach((w, i) => { const cols = WIDE ? 3 : 2; const cx = (i % cols + 0.5) / cols, cy = (Math.floor(i / cols) + 0.5) / Math.ceil(words.length / cols); out.push({ w, fx: clamp(cx + R.r(-0.12, 0.12), 0.1, 0.9), fy: clamp(cy + R.r(-0.08, 0.08), 0.06, 0.94), size: R.r(0.85, 1.25), drift: R.r(-1, 1) }); }); return out; })();
const EVENTS = (PIECE.events || []).map((e, i) => {
  const p = DATA.index(e.date, true); if (!isFinite(p)) { ISSUES.push(`event "${e.label}": date ${e.date} is outside the data`); return null; }
  if (e.spike !== false) { const v = DATA.vals[p], nb = []; for (let k = Math.max(0, p - 12); k <= Math.min(N - 1, p + 12); k++) if (k !== p) nb.push(DATA.vals[k]); nb.sort((a, b) => a - b); const med = nb[Math.floor(nb.length / 2)] || 0; if (!(v >= Math.max(1, med) * 3)) ISSUES.push(`event "${e.label}" at ${e.date}: the data shows no spike there (${v} vs a typical ${med}); set "spike": false if it is a milestone, not a jump`); }
  return { ...e, p, i, show: e.show != null ? when(e.show) : null, hide: e.hide != null ? when(e.hide) : null };
}).filter(Boolean);
// when does the playhead first reach an index
const reachT = (p) => { let lo = T_BUILD, hi = DURATION; if (playAt(hi) < p - 1e-6) return Infinity; for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (playAt(m) >= p - 1e-6) hi = m; else lo = m; } return hi; };
for (const e of EVENTS) { e.t0 = e.show ?? reachT(e.p); }  // the rise of period p is drawn between p - 1 and p
EVENTS.sort((a, b) => a.t0 - b.t0);
// a callout label stays up for 'hold' seconds (default 5), until the next callout, or until the end callout
EVENTS.forEach((e, i) => { const nxt = EVENTS[i + 1] ? EVENTS[i + 1].t0 - 0.1 : (PIECE.endCallout === false ? DURATION + 1 : reachT(N - 1) + 0.2); e.t1 = e.hide ?? Math.min(nxt, e.t0 + (e.hold ?? PIECE.calloutHold ?? 5)); });
const NOTES = DG.notes.map((n) => ({ ...n, t0: when(n.at), t1: n.until != null ? when(n.until) : Infinity })).sort((a, b) => a.t0 - b.t0);
const T_END = reachT(N - 1);
// since when has the playhead sat on the last period (null = not there now)
const END_SINCE = new Float64Array(FRAMES + 1).fill(-1); { let s = -1; for (let f = 0; f <= FRAMES; f++) { const at = playAt(f / FPS) >= N - 1 - 1e-6; s = at ? (s < 0 ? f / FPS : s) : -1; END_SINCE[f] = s; } }
const endSince = (t) => { const v = END_SINCE[Math.round(clamp(t * FPS, 0, FRAMES))]; return v < 0 ? null : v; };

// captions: chunks from the voice words
const CHUNKS = (() => {
  const outc = []; if (!VOICE || PIECE.captions === false) return outc;
  const maxC = PIECE.captions?.maxChars ?? (WIDE ? 30 : 22), maxW = PIECE.captions?.maxWords ?? 5;
  for (const Ln of VOICE.lines) { let cur = []; const flush = () => { if (cur.length) outc.push({ words: cur.map((w) => ({ ...w })), t0: cur[0].t0, t1: cur[cur.length - 1].t1 }); cur = []; }; for (const w of Ln.words) { const nx = [...cur, w], ch = nx.map((q) => q.w).join(' ').length; if (cur.length && (nx.length > maxW || ch > maxC)) flush(); cur.push(w); if (/[.,!?;:]$/.test(w.w)) flush(); } flush(); }
  for (let i = 0; i < outc.length; i++) { const nx = outc[i + 1]; outc[i].hide = nx ? Math.min(nx.t0, Math.max(outc[i].t1 + 0.4, nx.t0 - 0.02)) : outc[i].t1 + 0.6; }
  return outc;
})();

// ---------- y ticks: 1-2-5 steps, finer ticks fade out before the step changes ----------
function ticks(ymax) {
  const steps = []; for (let e = -1; e <= 9; e++) for (const m of [1, 2, 5]) steps.push(m * 10 ** e);
  let i = steps.findIndex((s) => ymax / s <= 8); if (i < 0) i = steps.length - 2; const fine = steps[i], coarse = steps[i + 1], fa = clamp((8 - ymax / fine) / 2.5), outT = [];
  for (let v = 0; v <= ymax * 1.0001; v += fine) { const isC = Math.abs(v / coarse - Math.round(v / coarse)) < 1e-6; outT.push({ v, a: isC ? 1 : fa }); }
  return outT;
}
const tickLabel = (v) => (PIECE.axis?.format === 'plain' ? fmtNum(v) : fmtCompact(v));

// ---------- frame ----------
function renderFrame(t) {
  t = clamp(t, 0, DURATION - 1e-4); BOXES = [];
  const x = X, p = playAt(t), ymax = yMaxAt(t), frac = p / Math.max(1, N - 1), tipC = colAt(frac), yOf = (v) => PL.y1 - (v / ymax) * PH;
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.filter = 'none'; x.shadowColor = 'transparent';
  // background: near-black, a faint haze up top, a glow rising from the bottom as the values grow
  x.fillStyle = PAL.bg; x.fillRect(0, 0, W, H);
  let g = x.createRadialGradient(W * 0.5, H * 0.18, 0, W * 0.5, H * 0.18, H * 0.7); g.addColorStop(0, rgba(hex(PAL.haze), 0.85)); g.addColorStop(1, rgba(hex(PAL.haze), 0)); x.fillStyle = g; x.fillRect(0, 0, W, H);
  const vf = clamp(cumAt(p) / Math.max(1, DATA.cum[N - 1])), glowA = (PIECE.glow ?? 1) * (0.06 + 0.34 * vf ** 1.2) * clamp(t / 0.8);
  g = x.createRadialGradient(W * (WIDE ? 0.78 : 0.7), H * 1.06, 0, W * (WIDE ? 0.78 : 0.7), H * 1.06, H * (WIDE ? 0.95 : 0.62)); g.addColorStop(0, rgba(tipC, glowA)); g.addColorStop(0.5, rgba(tipC, glowA * 0.35)); g.addColorStop(1, rgba(tipC, 0)); x.fillStyle = g; x.fillRect(0, 0, W, H);
  // texture words (decor, very faint)
  for (const tw0 of TEXTURE) { setFont(x, `${Math.round((WIDE ? 50 : 54) * tw0.size)}px DGSerifR`); x.fillStyle = rgba([255, 255, 255], PIECE.textureAlpha ?? 0.034); x.textAlign = 'center'; x.fillText(tw0.w, PL.x0 + tw0.fx * PW + tw0.drift * t * 1.2, PL.y0 + tw0.fy * PH); x.textAlign = 'left'; }
  drawHeader(x, t, p, tipC);
  drawChart(x, t, p, ymax, yOf, tipC);
  drawCaptions(x, t);
  drawFoot(x, t);
  // fade in / out
  const fin = PIECE.fadeIn === false ? 1 : clamp(t / (PIECE.fadeIn ?? 0.2)), fout = PIECE.fadeOut === false ? 1 : clamp((DURATION - t) / 0.4);
  let dip = 0; for (const c of CUTS) dip = Math.max(dip, 1 - Math.abs(t - c) / 0.16);
  const veil = Math.max(1 - Math.min(fin, fout), clamp(dip) * 0.9);
  if (veil > 0) { x.globalAlpha = veil; x.fillStyle = PAL.bg; x.fillRect(0, 0, W, H); x.globalAlpha = 1; }
  return true;
}
function drawHeader(x, t, p, tipC) {
  const tr = (px) => px * (PIECE.trackSeries ?? 0.34);
  // series line + headline
  if (PIECE.series) { const s = PIECE.series.toUpperCase(), px = WIDE ? 23 : 27, w = tw(x, s, sans(700, px), tr(px)), x0 = WIDE ? L.colX : W / 2 - w / 2; setFont(x, sans(700, px), tr(px)); x.fillStyle = PAL.label; x.fillText(s, x0, L.seriesY); box('series', s, x0, L.seriesY - px * 0.8, w, px); }
  if (PIECE.headline) {
    const s = PIECE.headline.toUpperCase(), f = fitLines(x, s, 700, L.headSize, L.headMaxW, WIDE ? 3 : 2, 0.035), lh = f.px * 1.2;
    f.lines.forEach((ln, i) => { const w = tw(x, ln, sans(700, f.px), f.px * 0.035), x0 = WIDE ? L.colX : W / 2 - w / 2, yb = L.headY + i * lh; setFont(x, sans(700, f.px), f.px * 0.035); x.fillStyle = PAL.title; x.fillText(ln, x0, yb); box('headline', ln, x0, yb - f.px * 0.8, w, f.px); });
    L._headLines = f.lines.length;
  }
  // counters: the year | the running total + its two-line label
  const year = String(DATA.yearOf(p)), total = fmtNum(Math.round(cumAt(p))), cC = lighten(tipC, 0.08);
  const labs = (COUNTER.label || []).map((s) => String(s).toUpperCase()), lpx = L.labelSize, ltr = lpx * 0.22;
  if (WIDE) {
    const yf = sans(600, L.yearSize), tf = sans(700, L.totalSize);
    if (PIECE.year !== false) { setFont(x, yf); drawNum(x, year, L.colX, L.yearY, yf, PAL.year, 'left'); const w = numW(x, year, yf).w; box('year', year, L.colX, L.yearY - L.yearSize * 0.74, w, L.yearSize * 0.76); x.fillStyle = rgba([255, 255, 255], 0.16); x.fillRect(L.colX, L.yearY + 26, L.colW * 0.9, 1.5); }
    setFont(x, tf); drawNum(x, total, L.colX, L.totalY, tf, rgba(cC), 'left'); const tw1 = numW(x, total, tf).w; box('total', total, L.colX, L.totalY - L.totalSize * 0.74, tw1, L.totalSize * 0.76);
    labs.forEach((s, i) => { if (!s) return; setFont(x, sans(700, lpx), ltr); x.fillStyle = rgba(cC, 0.95); const yb = L.totalY + 40 + i * lpx * 1.35; x.fillText(s, L.colX, yb); box('label', s, L.colX, yb - lpx * 0.8, tw(x, s, sans(700, lpx), ltr), lpx); });
  } else {
    const yf = sans(600, L.yearSize), tf = sans(700, L.totalSize), gap = 30;
    setFont(x, yf); const yw = PIECE.year === false ? 0 : numW(x, year, yf).w; setFont(x, tf); const twMax = numW(x, FINAL_TOTAL, tf).w;
    const lw = Math.max(0, ...labs.map((s) => tw(x, s, sans(700, lpx), ltr))), rowW = yw + (yw ? gap * 2 + 2 : 0) + twMax + 22 + lw, x0 = W / 2 - rowW / 2, yb = L.rowY;
    if (yw) { drawNum(x, year, x0, yb, yf, PAL.year, 'left'); box('year', year, x0, yb - L.yearSize * 0.74, yw, L.yearSize * 0.76); x.fillStyle = rgba([255, 255, 255], 0.18); x.fillRect(x0 + yw + gap, yb - L.yearSize * 0.7, 2, L.yearSize * 0.74); }
    const xr = x0 + yw + (yw ? gap * 2 + 2 : 0) + twMax; setFont(x, tf); const w1 = drawNum(x, total, xr, yb, tf, rgba(cC), 'right'); box('total', total, xr - w1, yb - L.totalSize * 0.74, w1, L.totalSize * 0.76);
    labs.forEach((s, i) => { if (!s) return; setFont(x, sans(700, lpx), ltr); x.fillStyle = rgba(cC, 0.95); const lx = xr + 22, ly = yb - L.totalSize * 0.5 + i * lpx * 1.45; x.fillText(s, lx, ly); box('label', s, lx, ly - lpx * 0.8, tw(x, s, sans(700, lpx), ltr), lpx); });
  }
  // accent: a small date label + one serif line (a story note, or the template filled from the data)
  const nt = [...NOTES].reverse().find((n) => t >= n.t0 && t < n.t1);
  let dateS = '', text = '', a = 1;
  if (nt) { dateS = nt.date ?? ''; text = nt.text; a = clamp((t - nt.t0) / 0.3) * (isFinite(nt.t1) ? clamp((nt.t1 - t) / 0.25) : 1); }
  else if (PIECE.accent && p >= 0) {
    const A = PIECE.accent, per = A.period || 'year', yr = DATA.yearOf(p), isLast = yr === DATA.yearOf(N - 1);
    const n = per === 'year' ? DATA.yearTotal(yr) : DATA.vals[Math.floor(p)], tmpl = (isLast && A.last) || (n === 1 && A.one) || A.text;
    if (n > 0 || A.showZero) { text = tmpl.replace('{n}', fmtNum(n)).replace('{year}', yr); dateS = per === 'year' ? String(yr) : periodLabel(DATA, Math.floor(p)); }
  }
  if (text) {
    const ac = lighten(tipC, 0.15), dpx = WIDE ? 18 : 19, dtr = dpx * 0.2;
    x.globalAlpha = a;
    if (WIDE) {
      setFont(x, sans(600, dpx), dtr); x.fillStyle = PAL.dim; x.fillText(String(dateS).toUpperCase(), L.colX, L.accDateY); if (dateS) box('accent date', dateS, L.colX, L.accDateY - dpx * 0.8, tw(x, String(dateS).toUpperCase(), sans(600, dpx), dtr), dpx);
      let px = L.accSize; setFont(x, serif(px)); while (px > 26 && x.measureText(text).width > L.accMaxW * 1.9) { px -= 1; setFont(x, serif(px)); }
      const lines = x.measureText(text).width <= L.accMaxW ? [text] : balance(x, text, serif(px), 0, L.accMaxW, 2); setFont(x, serif(px));
      x.fillStyle = rgba(ac); lines.slice(0, 2).forEach((ln, i) => { const yb = L.accY + i * px * 1.1; x.fillText(ln, L.colX, yb); box('accent', ln, L.colX, yb - px * 0.72, x.measureText(ln).width, px * 0.95); });
    } else {
      const ds = String(dateS).toUpperCase(), dw = ds ? tw(x, ds, sans(600, dpx), dtr) + 18 : 0;
      let px = L.accSize; setFont(x, serif(px)); while (px > 24 && x.measureText(text).width + dw > L.accMaxW) { px -= 1; setFont(x, serif(px)); }
      const total2 = dw + x.measureText(text).width, x0 = PL.x0 - 4;
      if (ds) { setFont(x, sans(600, dpx), dtr); x.fillStyle = PAL.dim; x.fillText(ds, x0, L.accY); box('accent date', ds, x0, L.accY - dpx * 0.8, dw - 18, dpx); }
      setFont(x, serif(px)); x.fillStyle = rgba(ac); x.fillText(text, x0 + dw, L.accY); box('accent', text, x0 + dw, L.accY - px * 0.72, total2 - dw, px * 0.95);
    }
    x.globalAlpha = 1;
  }
}
function drawChart(x, t, p, ymax, yOf, tipC) {
  // grid + y labels
  const tk = ticks(ymax), lpx = L.tick;
  for (const k of tk) { const y = yOf(k.v); if (y < PL.y0 - 2) continue; x.globalAlpha = k.a; x.fillStyle = k.v === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.055)'; x.fillRect(PL.x0, Math.round(y), PW, 1.4); if (k.a > 0.02) { const s = tickLabel(k.v); setFont(x, sans(500, lpx), 0.5); x.fillStyle = PAL.dim; x.textAlign = 'right'; x.fillText(s, PL.x0 - 14, y + lpx * 0.36); x.textAlign = 'left'; if (k.a > 0.5) box('y label', s, PL.x0 - 14 - tw(x, s, sans(500, lpx), 0.5), y - lpx * 0.45, tw(x, s, sans(500, lpx), 0.5), lpx * 0.9); } }
  x.globalAlpha = 1;
  // y title (rotated) + x labels
  if (PIECE.axis?.title) { const s = PIECE.axis.title.toUpperCase(), px = WIDE ? 13 : 13.5, tr = px * 0.24; x.save(); x.translate(PL.x0 - (WIDE ? 86 : 0.098 * W), (PL.y0 + PL.y1) / 2); x.rotate(-Math.PI / 2); setFont(x, sans(600, px), tr); x.fillStyle = PAL.faint; x.textAlign = 'center'; x.fillText(s, 0, 0); x.restore(); x.textAlign = 'left'; }
  const yrs = DATA.yearTicks(PIECE.axis?.yearStep);
  for (const yr of yrs) { const px0 = xOf(DATA.index(`${yr}-01`, true)), s = String(yr); setFont(x, sans(500, lpx), 0.6); const w = tw(x, s, sans(500, lpx), 0.6); x.fillStyle = PAL.dim; x.fillText(s, px0 - w / 2, L.xLabY); box('x label', s, px0 - w / 2, L.xLabY - lpx * 0.75, w, lpx * 0.9); x.fillStyle = 'rgba(255,255,255,0.12)'; x.fillRect(px0, PL.y1 + 4, 1.2, 7); }
  // the line up to the playhead
  const pts = [], end = Math.min(p, N - 1); for (let i = 0; i <= Math.floor(end); i++) pts.push([xOf(i), yOf(SER[i])]);
  if (end > Math.floor(end)) pts.push([xOf(end), yOf(serAt(end))]);
  if (pts.length >= 2) {
    x.save(); x.beginPath(); x.rect(PL.x0 - 2, PL.y0 - 24, PW + 30, PH + 26); x.clip();
    const grad = (a, lift = 0) => { const lg = x.createLinearGradient(PL.x0, 0, PL.x1, 0); STOPS.forEach((c, i) => lg.addColorStop(STOPAT[i], rgba(lighten(c, lift), a))); return lg; };
    const pathIt = (c) => { c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]); };
    // area: gradient fill + fine horizontal hatch lines + a darker foot
    x.beginPath(); x.moveTo(pts[0][0], PL.y1); for (const q of pts) x.lineTo(q[0], q[1]); x.lineTo(pts[pts.length - 1][0], PL.y1); x.closePath();
    x.save(); x.clip();
    x.fillStyle = grad(PIECE.areaAlpha ?? 0.3); x.fillRect(PL.x0, PL.y0 - 30, PW + 30, PH + 30);
    x.globalAlpha = 0.55; x.strokeStyle = grad(0.55, 0.2); x.lineWidth = 1.1; x.beginPath(); for (let y = PL.y1 - 3; y > PL.y0 - 30; y -= WIDE ? 6 : 7) { x.moveTo(PL.x0, y + 0.5); x.lineTo(PL.x1 + 30, y + 0.5); } x.stroke(); x.globalAlpha = 1;
    const vg = x.createLinearGradient(0, PL.y0, 0, PL.y1); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.42)'); x.fillStyle = vg; x.fillRect(PL.x0, PL.y0 - 30, PW + 30, PH + 30);
    x.restore();
    // glow: the line on a half-size canvas, blurred, added on top
    gx.setTransform(GS, 0, 0, GS, 0, 0); gx.clearRect(0, 0, W, H); gx.lineJoin = 'round'; gx.lineCap = 'round'; gx.strokeStyle = grad(0.9, 0.1); gx.lineWidth = WIDE ? 9 : 10; pathIt(gx); gx.stroke();
    x.save(); x.globalCompositeOperation = 'lighter'; x.filter = `blur(${WIDE ? 9 : 10}px)`; x.drawImage(glowC, 0, 0, W, H); x.filter = 'blur(3px)'; x.globalAlpha = 0.55; x.drawImage(glowC, 0, 0, W, H); x.restore();
    // the core line: near white, tinted toward the gradient
    x.lineJoin = 'round'; x.lineCap = 'round'; x.strokeStyle = grad(1, 0.62); x.lineWidth = WIDE ? 3.4 : 3.8; pathIt(x); x.stroke();
    x.restore();
    // tip: a glowing dot
    const [tx, ty] = pts[pts.length - 1];
    let rg = x.createRadialGradient(tx, ty, 0, tx, ty, 46); rg.addColorStop(0, rgba(lighten(tipC, 0.3), 0.75)); rg.addColorStop(0.35, rgba(tipC, 0.28)); rg.addColorStop(1, rgba(tipC, 0)); x.fillStyle = rg; x.fillRect(tx - 50, ty - 50, 100, 100);
    x.fillStyle = '#ffffff'; x.beginPath(); x.arc(tx, ty, WIDE ? 5.5 : 6.5, 0, Math.PI * 2); x.fill();
    // callouts at events (the newest one shows its label; older ones keep a small ring)
    const shown = [];
    for (const e of EVENTS) {
      if (t < e.t0 || t < T_BUILD) continue;
      const ex = xOf(e.p), ey = yOf(SER[e.p]);
      x.strokeStyle = rgba(lighten(colAt(e.p / (N - 1)), 0.3), 0.85); x.lineWidth = 2; x.beginPath(); x.arc(ex, ey, 8, 0, Math.PI * 2); x.stroke();
      const a = clamp((t - e.t0) / 0.35) * clamp((e.t1 - t) / 0.3); if (a <= 0.01) continue;
      shown.push(callout(x, ex, ey, e.label, e.sub, colAt(e.p / (N - 1)), a, e.side));
    }
    // the end callout: the final value at the tip
    const since = endSince(t);
    if (PIECE.endCallout !== false && since != null && t >= since + 0.15) {
      const a = clamp((t - since - 0.15) / 0.4), ec = PIECE.endCallout || {};
      shown.push(callout(x, tx, ty, (ec.label || '{v}').replace('{v}', fmtV(SER[N - 1])), ec.sub ? ec.sub.replace('{v}', fmtV(SER[N - 1])) : '', tipC, a, ec.side || 'left', true));
    } else if (PIECE.tipLabel !== false) {
      // live value next to the tip (hidden when a callout is near)
      const s = fmtV(serAt(end)), px = WIDE ? 19 : 21; setFont(x, sans(700, px), 0.5); const w = tw(x, s, sans(700, px), 0.5), bx = tx - w - 14, by = ty - 16;
      const bb = { x: bx, y: by - px * 0.8, w, h: px };
      if (!shown.some((s2) => s2 && bb.x < s2.x + s2.w && s2.x < bb.x + bb.w && bb.y < s2.y + s2.h && s2.y < bb.y + bb.h) && by - px > PL.y0 - 26 && bx > PL.x0) { x.fillStyle = rgba(lighten(tipC, 0.2), 0.95); x.fillText(s, bx, by); box('tip', s, bb.x, bb.y, bb.w, bb.h); }
    }
  }
}
// a callout: value/label in bold + a tracked-caps sub line, above the point, right-aligned to it (or left-aligned)
function callout(x, px0, py0, label, sub, c, a, side = 'left', big = false) {
  const lp = big ? (WIDE ? 32 : 36) : (WIDE ? 21 : 23), sp = WIDE ? 12.5 : 13.5, ltr = big ? 0.5 : lp * 0.12, str = sp * 0.2;
  const lw = tw(x, label, sans(700, lp), ltr), sw = sub ? tw(x, sub.toUpperCase(), sans(600, sp), str) : 0, w = Math.max(lw, sw);
  const right = side !== 'right', xr = right ? px0 - 12 : px0 + 12 + w, yb = py0 - (sub ? 34 : 18) - (big ? 6 : 0);
  let x0 = xr - w; const top = yb - lp * 0.8;
  x.globalAlpha = a;
  x.strokeStyle = rgba(lighten(c, 0.3), 0.5); x.lineWidth = 1.2; x.beginPath(); x.moveTo(px0 + (right ? -6 : 6), py0 - 6); x.lineTo(right ? xr + 2 : x0 - 2, yb + (sub ? 16 : 6)); x.stroke();
  setFont(x, sans(700, lp), ltr); x.fillStyle = rgba(lighten(c, big ? 0.1 : 0.35)); x.fillText(label, xr - lw, yb);
  if (sub) { setFont(x, sans(600, sp), str); x.fillStyle = rgba(lighten(c, 0.15), 0.8); x.fillText(sub.toUpperCase(), xr - sw, yb + sp * 1.5); }
  x.globalAlpha = 1;
  const bb = { x: x0, y: top, w, h: (sub ? yb + sp * 1.5 + 3 : yb + 4) - top };
  if (a > 0.5) box(big ? 'end callout' : 'callout', label, bb.x, bb.y, bb.w, bb.h);
  return bb;
}
function drawCaptions(x, t) {
  if (!CHUNKS.length) return;
  const ch = CHUNKS.find((c) => t >= c.t0 - 0.03 && t < c.hide); if (!ch) return;
  let px = L.capSize; const font = (q) => sans(700, q); const text = ch.words.map((w) => w.w).join(' ');
  while (px > 30 && tw(x, text, font(px), 0) > L.capMaxW) px -= 1;
  setFont(x, font(px)); const sp = x.measureText(' ').width, full = x.measureText(text).width; let cx = L.capX - full / 2;
  const k = clamp((t - ch.t0 + 0.03) / 0.12);
  x.save(); x.shadowColor = 'rgba(0,0,0,0.7)'; x.shadowBlur = 14; x.globalAlpha = 0.25 + 0.75 * k;
  ch.words.forEach((w, i) => { const nx = ch.words[i + 1], on = t >= w.t0 - 0.03 && t < (nx ? nx.t0 - 0.03 : ch.hide); x.fillStyle = on ? PAL.label : '#f4f6fa'; x.fillText(w.w, cx, L.capY + px * 0.35); cx += x.measureText(w.w).width + sp; });
  x.restore();
  box('caption', text, L.capX - full / 2, L.capY - px * 0.45, full, px * 0.95);
}
function drawFoot(x, t) {
  if (!PIECE.footnote) return;
  const s = PIECE.footnote.toUpperCase(), px = L.footSize, tr = px * 0.14; setFont(x, sans(600, px), tr);
  const words = s.split(' '), lines = []; let cur = ''; for (const w of words) { const nx = cur ? cur + ' ' + w : w; if (cur && tw(x, nx, sans(600, px), tr) > L.footMaxW) { lines.push(cur); cur = w; } else cur = nx; } lines.push(cur);
  x.fillStyle = PAL.dim; x.globalAlpha = 0.9;
  lines.forEach((ln, i) => { const w = tw(x, ln, sans(600, px), tr), x0 = L.footAlign === 'center' ? L.footX - w / 2 : L.footX, yb = L.footY + i * px * 1.55; setFont(x, sans(600, px), tr); x.fillText(ln, x0, yb); box('footnote', ln, x0, yb - px * 0.8, w, px); });
  x.globalAlpha = 1;
}
window.renderFrame = renderFrame;

// ---------- check + audio support ----------
window.textBoxes = (t) => { renderFrame(t); return { boxes: BOXES.slice(), shot: (VOICE?.lines || []).filter((l) => l.t0 - 0.05 <= t).pop()?.id || 'music', moving: false }; };
window.renderAudioWav = async () => {
  if (!AUDIO?.renderScore) return null;
  const ev = [];
  for (const e of EVENTS) if (isFinite(e.t0) && e.t0 < DURATION) ev.push({ type: 'ding', t: e.t0, gain: 0.55 });
  if (isFinite(T_END) && T_END + 0.15 < DURATION && PIECE.endCallout !== false) ev.push({ type: 'ding', t: T_END + 0.15, gain: 0.7 });
  for (const s of DG.sfx) ev.push({ type: s.type, t: when(s.at), gain: s.gain ?? 0.6, dur: s.dur });
  for (const c of CUTS) ev.push({ type: 'swoosh', t: Math.max(0, c - 0.25), dur: 0.5, gain: 0.7 });
  return AUDIO.renderScore(DURATION, { mood: 'calm', ...(PIECE.music || {}) }, ev.filter((e) => e.t >= 0 && e.t < DURATION));
};
window.captionsSrt = () => {
  if (!VOICE) return '';
  const cues = []; for (const Ln of VOICE.lines) { let cur = []; const flush = () => { if (cur.length) cues.push({ t0: cur[0].t0, t1: cur[cur.length - 1].t1, text: cur.map((w) => w.w).join(' ') }); cur = []; }; for (const w of Ln.words) { const nx = [...cur, w].map((q) => q.w).join(' '); if (cur.length && (nx.length > 42 || cur.length >= 7)) flush(); cur.push(w); if (/[.!?;:]$/.test(w.w) || (/,$/.test(w.w) && cur.length >= 4)) flush(); } flush(); }
  const ts = (s) => { const ms = Math.max(0, Math.round(s * 1000)), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  for (let i = 0; i < cues.length; i++) { const nx = cues[i + 1]; cues[i].end = Math.max(cues[i].t1 + 0.15, cues[i].t0 + 0.6); if (nx) cues[i].end = Math.min(cues[i].end, nx.t0 - 0.02); }
  return cues.map((c, i) => `${i + 1}\n${ts(c.t0)} --> ${ts(c.end)}\n${c.text}\n`).join('\n');
};
window.LAYOUT = { issues: ISSUES, points: N, cuts: CUTS, events: EVENTS.map((e) => ({ label: e.label, date: e.date, t: +e.t0.toFixed(2) })), total: DATA.cum[N - 1], range: [DATA.labels[0], DATA.labels[N - 1]], keys: KEYS.map((k) => [+k.t.toFixed(2), DATA.labels[Math.round(k.p)]]), tEnd: +T_END.toFixed(2) };
window.TIMELINE = { fps: FPS, frames: FRAMES, width: W, height: H, duration: DURATION, shots: (VOICE?.lines || [{ id: 'music', t0: 0, t1: DURATION }]).map((l, i, a) => ({ key: l.id, t0: +(i === 0 ? 0 : l.t0).toFixed(3), t1: +(a[i + 1] ? a[i + 1].t0 : DURATION).toFixed(3), hasScene: true })), estimated: !!VOICE?.estimated, chunks: CHUNKS.length };
if (!QS.has('export')) {
  if (QS.has('t')) renderFrame(parseFloat(QS.get('t')));
  else { const start = performance.now(); const tick = () => { renderFrame(((performance.now() - start) / 1000) % DURATION); requestAnimationFrame(tick); }; requestAnimationFrame(tick); }
}
window.READY = true;
