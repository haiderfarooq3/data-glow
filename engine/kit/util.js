// terminal-news util: numbers, easing, seeded randomness and colour maths shared by every kit file.
// Deterministic: never Math.random() or Date. Use RNG(...keys) with stable keys and the shot time t.
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, k) => a + (b - a) * k;
export const smooth = (k) => { k = clamp(k); return k * k * (3 - 2 * k); };
export const DEG = Math.PI / 180;
export const EASE = {
  linear: (k) => clamp(k),
  in: (k) => clamp(k) ** 2,
  out: (k) => 1 - (1 - clamp(k)) ** 2,
  inOut: (k) => smooth(k),
  out3: (k) => 1 - (1 - clamp(k)) ** 3,
  in3: (k) => clamp(k) ** 3,
  inOut3: (k) => { k = clamp(k); return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; },
  back: (k) => { k = clamp(k); const c = 1.70158; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2; },
};
// eased 0..1 progress of t between t0 and t1
export const span = (t, t0, t1, ease = 'inOut') => (EASE[ease] || EASE.inOut)((t - t0) / Math.max(1e-6, t1 - t0));
// 0 -> 1 -> 0 bump between t0 and t1 with soft edges of length e
export const bump = (t, t0, t1, e = 0.15) => smooth((t - t0) / e) * smooth((t1 - t) / e);

// ---------- seeded randomness ----------
export function hash(str) { let h = 2166136261 >>> 0; str = String(str); for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function RNG(...keys) {
  let a = hash(keys.join('|')) || 1;
  const f = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return {
    f,
    r: (lo = 0, hi = 1) => lo + (hi - lo) * f(),
    i: (lo, hi) => Math.floor(lo + (hi - lo + 1) * f()),
    pick: (arr) => arr[Math.floor(f() * arr.length)],
    sign: () => (f() < 0.5 ? -1 : 1),
    n: () => (f() + f() + f() - 1.5) / 1.5, // roughly -1..1, bell shaped
  };
}
// smooth value noise in 1D (seeded), range about -1..1
export function noise1(x, seed = 0) {
  const i = Math.floor(x), k = x - i, s = smooth(k);
  const v = (n) => { const h = hash(`${seed}:${n}`); return (h / 4294967296) * 2 - 1; };
  return lerp(v(i), v(i + 1), s);
}
// ---------- colour ----------
export function rgb(c) {
  if (Array.isArray(c)) return c;
  c = String(c).trim();
  if (c[0] === '#') { let h = c.slice(1); if (h.length === 3) h = h.split('').map((x) => x + x).join(''); const n = parseInt(h.slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const m = /rgba?\(([^)]+)\)/.exec(c); if (m) { const p = m[1].split(',').map((x) => parseFloat(x)); return [p[0], p[1], p[2]]; }
  return [255, 255, 255];
}
export const hex = (a) => '#' + a.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
export const mix = (a, b, k) => { const A = rgb(a), B = rgb(b); return hex([lerp(A[0], B[0], k), lerp(A[1], B[1], k), lerp(A[2], B[2], k)]); };
export const rgba = (c, a = 1) => { const A = rgb(c); return `rgba(${A[0] | 0},${A[1] | 0},${A[2] | 0},${a})`; };
// scale a colour's brightness (k > 1 pushes toward white-hot like fresh phosphor)
export const bright = (c, k) => { const A = rgb(c); if (k <= 1) return hex(A.map((v) => v * k)); const w = clamp(k - 1); return hex(A.map((v) => lerp(v, 255, w * 0.85))); };
