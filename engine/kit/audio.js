// sketchnote audio: the music bed and the drawing sound effects, synthesized at render time in one
// OfflineAudioContext (48 kHz stereo). Original synthesis only: no samples, no recordings.
// Deterministic: seeded noise, fixed schedules, no clock in the sound, so a piece always renders the same WAV
// (same md5). Music and effects are drawn in JS sample by sample; Web Audio only runs the reverbs, the tape/EQ filters
// and the fades, and no node ever sums more than 2 inputs (Chrome adds 3+ inputs in an order that changes between
// runs). Adapted from terminal-news's audio.js (MIT, Haider Farooq).
//
//   renderScore(duration, opts = {}, events = []) -> base64 of a 16-bit stereo 48 kHz WAV with exactly
//   Math.ceil(duration * 48000) frames. The exporter mixes the voice over it (ducked) and normalises to -14 LUFS.
//   musicPlan(duration, opts) -> { mood, bpm, beat, bar, cadence, key, bars: [{ t, chord }] }: the plan the score
//   uses (handy for cutting on the beat). The tempo is tuned inside the mood's range so the bars fit the piece.
//
//   opts   mood: 'study' (default: warm lo-fi notebook bed, 78-86 bpm: electric-piano 7th/9th chords with a little
//                tremolo, round upright-style bass, soft kick, rim on 2 and 4, swung brushes, tape wow + saturation;
//                a 4-bar loop whose last 2 bars change every other time, a drum break every 8 bars)
//                'bright' (98-110 bpm curious explainer: marimba arpeggios, light ukulele-style strums, bouncy bass,
//                light claps + shaker, soft kick)
//                'calm' (66-78 bpm: felt-piano broken chords over a low pedal note + a soft pad, no drums)
//                'none' (effects only)
//          Every mood ENDS ON THE HOME CHORD: the bars are laid out backwards from a final cadence (V -> I) that lands
//          2.2 s before the end and rings out; drums stop there. The first bar may start before 0 (it fades in).
//          seed (key, progression, patterns and every random choice), fadeIn 0.8, fadeOut 2 (music only, s; the
//          fade-out is a raised cosine, so the home chord's attack is heard), musicGain 1, sfxGain 1 (every effect),
//          drawGain 1 (the pen sounds scribble/write/tap/erase/cap, on top of sfxGain)
//   events [{ t, type, ...params, gain?, pan? }] in any order; t in seconds; t < 0 or t >= duration is dropped.
//          scribble { dur, tool: 'liner'|'marker'|'highlighter', speed = 0.5 }  one pen stroke (pen-pressure envelope:
//                   soft attack/release, 6-12 Hz hand wobble; liner = fine bright scratch, marker = softer felt rub
//                   with a faint squeak, highlighter = wide soft swish; faster = louder + brighter). Never clicky.
//          write { dur, chars, text? }  handwriting: liner scratch in letter-sized bursts (9-13 a second from
//                   chars / dur), pen lifts between some letters and a pause at each word gap (at the spaces of
//                   `text` when given, else every 3-6 letters)
//          tap      the pen touching down (tiny soft tick, very quiet)
//          pop      a sticky note / card slapped onto the paper (soft papery slap + desk thump)
//          swoosh { dur = 0.6 }  the camera gliding across the page (quiet airy whoosh, loudest at 55% of dur)
//          page { dur = 1.2 }    paper rustle (the big pull-back to the whole page)
//          cap      marker cap pulled off (soft suction pop + plastic click)
//          erase { dur }  scribbling something out (fast back-and-forth marker rub)
//          ding { f?, note? }  a soft bright chime (one note, ~1 s tail); default pitch = the key's home note
//          gain multiplies one event, pan (-1..1) overrides its stereo place (pen sounds sit near the centre).
// Levels (measured, see the bottom of this header): each mood's music alone is about -24 LUFS, peaks under -8 dBFS,
// with a ~4.5 dB dip around 1.5 kHz to leave room for the voice; it dips 1.5-3 dB under page/swoosh/pop/ding.
// Measured 2026-12-06 (50 s, ffmpeg ebur128): music alone study -24.0 LUFS / -7.7 dBTP, bright -24.0 / -10.3,
// calm -24.0 / -10.8. A back-to-back chain of strokes alone: liner -31.4, marker -31.5, highlighter -32.5, write -31.5
// LUFS (about 8 dB under the music); erase about 3 dB above a scribble. Peaks at gain 1 (dBFS): pop -15, ding -16.5,
// page -17, swoosh -22.5, cap -21.5, tap -32. A 50 s study bed with 88 events ~2.8 s in headless Chromium; 230 s with
// 1,148 events ~12 s. Keep the exporter's musicDb at -8 (as terminal-news).
// A look-ahead limiter holds the whole bed's sample peak at or below -6 dBFS.
import { RNG, clamp } from './util.js';

const SR = 48000, TAU = Math.PI * 2, NM = (1 << 17) - 1, CEIL = 0.5; // limiter ceiling: -6 dBFS
const MIDI = (m) => 440 * 2 ** ((m - 69) / 12);
const db = (d) => 10 ** (d / 20);
const sm = (k) => { k = clamp(k); return k * k * (3 - 2 * k); };
const pc12 = (m) => ((m % 12) + 12) % 12;
// diagnostics of the last render (not part of the sound): plan, peak before the limiter, limiter gain, NaNs, timings
export const lastStats = {};

// sine table: sn(x) = sin(2 pi x) with x in cycles (any sign), linearly interpolated (error ~1e-6)
const TN = 4096, SIN = new Float32Array(TN + 2);
for (let i = 0; i < TN + 2; i++) SIN[i] = Math.sin((TAU * i) / TN);
const sn = (x) => { const y = (x - Math.floor(x)) * TN, i = y | 0; return SIN[i] + (SIN[i + 1] - SIN[i]) * (y - i); };

// ---------- sample-level helpers (mono Float32Arrays at 48 kHz) ----------
const arr = (sec) => new Float32Array(Math.max(1, Math.ceil(sec * SR)));
const fill = (sec, fn) => { const a = arr(sec); for (let i = 0; i < a.length; i++) a[i] = fn(i / SR, i); return a; };
function peakOf(...as) { let p = 0; for (const a of as) for (let i = 0; i < a.length; i++) { const v = a[i] < 0 ? -a[i] : a[i]; if (v > p) p = v; } return p; }
// scale one or more arrays together so their joint peak is `target`; returns the first
function norm(target, ...as) { const p = peakOf(...as); if (p > 1e-9) { const k = target / p; for (const a of as) for (let i = 0; i < a.length; i++) a[i] *= k; } return as[0]; }
// sum parts into one array, each scaled to its own peak first: mixdown(0.3, [click, 1], [body, 0.5])
function mixdown(sec, ...parts) { const out = arr(sec); for (const [p, g] of parts) { const k = g / Math.max(1e-9, peakOf(p)), n = Math.min(out.length, p.length); for (let i = 0; i < n; i++) out[i] += p[i] * k; } return out; }
function fadeEnds(a, inS = 0, outS = 0.003) { const ni = Math.min(a.length, Math.round(inS * SR)), no = Math.min(a.length, Math.round(outS * SR)); for (let i = 0; i < ni; i++) a[i] *= i / ni; for (let i = 0; i < no; i++) a[a.length - 1 - i] *= i / no; return a; }
// equal-power pan, unity in both channels at the centre
const panGains = (pan) => { const th = ((clamp(pan, -1, 1) + 1) * Math.PI) / 4; return [Math.cos(th) * Math.SQRT2, Math.sin(th) * Math.SQRT2]; };
// add a mono sound (panned) or a stereo pair (a = left, aR = right) into a bus { L, R, n } at time t
function place(B, a, t, gain = 1, pan = 0, aR = null) {
  const i0 = Math.round(t * SR); if (i0 < 0 || i0 >= B.n) return;
  const n = Math.min(a.length, B.n - i0, aR ? aR.length : Infinity);
  if (aR) for (let i = 0; i < n; i++) { B.L[i0 + i] += a[i] * gain; B.R[i0 + i] += aR[i] * gain; }
  else { const [gl, gr] = panGains(pan); for (let i = 0; i < n; i++) { const v = a[i] * gain; B.L[i0 + i] += v * gl; B.R[i0 + i] += v * gr; } }
  B.used = true;
}
// state-variable filter (trapezoidal integration, stable under fast cutoff changes): .lp .bp (unity peak) .hp
function SVF(fc = 1000, q = 0.707) {
  const f = {
    ic1: 0, ic2: 0, k: 1, a1: 0, a2: 0, a3: 0, lp: 0, bp: 0, hp: 0,
    set(fc2, q2 = 0.707) { const g = Math.tan((Math.PI * clamp(fc2, 10, SR * 0.45)) / SR); f.k = 1 / q2; f.a1 = 1 / (1 + g * (g + f.k)); f.a2 = g * f.a1; f.a3 = g * f.a2; return f; },
    run(v0) { const v3 = v0 - f.ic2, v1 = f.a1 * f.ic1 + f.a2 * v3, v2 = f.ic2 + f.a2 * f.ic1 + f.a3 * v3; f.ic1 = 2 * v1 - f.ic1; f.ic2 = 2 * v2 - f.ic2; f.lp = v2; f.bp = v1 * f.k; f.hp = v0 - f.k * v1 - v2; return f; },
  };
  return f.set(fc, q);
}
// 2.7 s of seeded white noise; every sound reads it from its own seeded offset
function noiseTable(seed) { const R = RNG('noise', seed), a = new Float32Array(NM + 1); for (let i = 0; i <= NM; i++) a[i] = R.f() * 2 - 1; return a; }
// a band-passed noise click added into `a` at t0: 0.25 ms attack, exponential decay with time constant tau
function burst(a, t0, f, q, tau, g, noise, off) {
  const i0 = Math.max(0, Math.round(t0 * SR)), n = Math.min(a.length - i0, Math.ceil(tau * 8 * SR)), bp = SVF(f, q), at = Math.max(1, Math.round(0.00025 * SR));
  for (let i = 0; i < n; i++) a[i0 + i] += bp.run(noise[(off + i) & NM]).bp * Math.min(1, i / at) * Math.exp(-i / (tau * SR)) * g;
}
const rcos = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k)); // raised cosine 0 -> 1

// ---------- pen on paper ----------
// friction noise through the tool's filters: a band that rises with pen speed, a little high hiss, a rough
// amplitude flutter (paper fibres) and sparse tiny fibre ticks; marker adds a faint felt squeak
const TOOLS = {
  liner: { bp: 3200, bpS: 2600, q: 1.05, hp: 2600, hiss: 0.2, rough: [140, 560], rd: 0.6, ticks: [120, 380], tf: 6400, tq: 2.4, tmix: 1.4, lp: 10500, sq: 0, lvl: 1 },
  marker: { bp: 1150, bpS: 1050, q: 0.75, hp: 900, hiss: 0.16, rough: [70, 240], rd: 0.45, ticks: [40, 140], tf: 2900, tq: 1.8, tmix: 0.7, lp: 5800, sq: 0.55, lvl: 1.12 },
  highlighter: { bp: 850, bpS: 800, q: 0.42, hp: 600, hiss: 0.3, rough: [35, 110], rd: 0.25, ticks: [0, 0], tf: 3000, tq: 1, tmix: 0, lp: 3900, sq: 0, lvl: 1.06 },
};
// env: Float32Array pressure (0..~1.3) per sample; spd: number or Float32Array (one value per 32 samples), 0..1
function penPass(env, spd, tool, R, noise) {
  const P = TOOLS[tool] || TOOLS.liner, n = env.length, out = new Float32Array(n);
  const bp = SVF(P.bp, P.q), hp = SVF(P.hp, 0.7), lp = SVF(P.lp, 0.6), rl = SVF(200, 0.7), tk = SVF(P.tf, P.tq), sq = P.sq ? SVF(2000, 14) : null;
  const o1 = R.i(0, NM), o2 = R.i(0, NM), o3 = R.i(0, NM), sqF = R.r(1700, 2500), num = typeof spd === 'number';
  let s = num ? spd : spd[0], nextTick = R.i(0, 200), sqOn = 0, sqT = 0, sqNext = 0;
  for (let i = 0; i < n; i++) {
    if ((i & 31) === 0) {
      s = num ? spd : spd[i >> 5];
      bp.set(P.bp + P.bpS * s, P.q); rl.set(P.rough[0] + (P.rough[1] - P.rough[0]) * s, 0.7);
      if (sq) { if (i >= sqNext) { sqT = R.f() < 0.35 ? R.r(0.5, 1) : 0; sqNext = i + Math.round(R.r(0.04, 0.12) * SR); } sq.set(sqF * (0.9 + 0.2 * s), 14); }
    }
    bp.run(noise[(o1 + i) & NM]); hp.run(noise[(o2 + i) & NM]); rl.run(noise[(o3 + i) & NM]);
    let r = rl.lp * 6; r = r > 1 ? 1 : r < -1 ? -1 : r;
    let v = (bp.bp + P.hiss * hp.hp) * (1 + P.rd * r);
    if (P.tmix) {
      let imp = 0;
      if (i >= nextTick) { imp = (R.f() < 0.5 ? -1 : 1) * R.r(0.35, 1); const rate = P.ticks[0] + (P.ticks[1] - P.ticks[0]) * s; nextTick = i + Math.max(12, Math.round((-Math.log(1 - R.f() * 0.999) / Math.max(1, rate)) * SR)); }
      v += P.tmix * tk.run(imp).bp;
    }
    if (sq) { sqOn += (sqT - sqOn) * 0.0015; v += P.sq * sqOn * sq.run(bp.bp).bp * 3; }
    out[i] = lp.run(v).lp * env[i];
  }
  return out;
}
// scale a pen sound so its pressed part (env >= half its peak) has the given RMS
function rmsTo(a, env, target) {
  let pk = 0; for (let i = 0; i < env.length; i++) if (env[i] > pk) pk = env[i];
  let s = 0, c = 0; for (let i = 0; i < a.length; i++) if (env[i] >= pk * 0.5) { s += a[i] * a[i]; c++; }
  const r = Math.sqrt(s / Math.max(1, c)); if (r > 1e-9) { const k = target / r; for (let i = 0; i < a.length; i++) a[i] *= k; }
  return a;
}
// the hand: pressure with soft attack/release and a 6-12 Hz wobble (+ a slower second one), speed follows it a little
function strokeEnv(n, R, att, rel, wob, s0) {
  const env = new Float32Array(n), spd = new Float32Array((n >> 5) + 2), f1 = R.r(6, 12) / SR, f2 = R.r(2.5, 4.5) / SR, p1 = R.f(), p2 = R.f();
  const w1 = wob * R.r(0.7, 1), w2 = wob * R.r(0.3, 0.6), tilt = R.r(-0.18, 0.18), a = Math.max(1, att * SR), r = Math.max(1, rel * SR);
  for (let i = 0; i < n; i++) {
    const m = w1 * sn(f1 * i + p1) + w2 * sn(f2 * i + p2);
    env[i] = rcos(i / a) * rcos((n - i) / r) * (1 + m + tilt * (i / n - 0.5));
    if ((i & 31) === 0) spd[i >> 5] = clamp(s0 * (0.85 + 0.6 * m), 0, 1);
  }
  return { env, spd };
}
function scribbleSound(R, noise, dur, tool, speed) {
  dur = clamp(dur ?? 0.5, 0.03, 20); tool = TOOLS[tool] ? tool : 'liner';
  const s0 = clamp(speed ?? 0.5), n = Math.ceil(dur * SR), soft = tool === 'highlighter' ? 1.6 : 1;
  const { env, spd } = strokeEnv(n, R, Math.min(0.03 * soft, dur * 0.35), Math.min(0.05 * soft, dur * 0.45), tool === 'highlighter' ? 0.12 : 0.24, s0);
  const a = penPass(env, spd, tool, R, noise);
  return rmsTo(a, env, LEVEL.scribble * TOOLS[tool].lvl * (0.55 + 0.9 * s0));
}
// handwriting: letters of 1-3 pen moves each, lifts between some letters, a pause at word gaps
function writeSound(R, noise, dur, chars, text) {
  dur = clamp(dur ?? 1, 0.08, 30);
  const nc = typeof text === 'string' && text.length ? text.length : Math.max(1, Math.round(chars ?? dur * 11));
  const rate = clamp(nc / dur, 9, 13), nL = Math.max(1, Math.round(dur * rate));
  // word gaps: at the spaces of `text` (mapped onto the letter count), else every 3-6 letters
  const gapAfter = new Uint8Array(nL);
  if (typeof text === 'string' && /\s/.test(text)) { for (let k = 0; k < text.length; k++) if (/\s/.test(text[k])) { const j = Math.min(nL - 2, Math.floor((k / text.length) * nL)); if (j >= 0) gapAfter[j] = 1; } }
  else { let j = R.i(2, 5); while (j < nL - 1) { gapAfter[j] = 1; j += R.i(3, 6); } }
  let gaps = 0; for (let j = 0; j < nL - 1; j++) gaps += gapAfter[j];
  const gapS = Math.min(0.09, (dur * 0.3) / Math.max(1, gaps)), letS = (dur - gaps * gapS) / nL;
  const n = Math.ceil(dur * SR), env = new Float32Array(n), spd = new Float32Array((n >> 5) + 2).fill(0.5);
  let t = 0;
  for (let j = 0; j < nL; j++) {
    const L = letS * R.r(0.75, 1.25), i0 = Math.round(t * SR), i1 = Math.min(n, Math.round((t + L) * SR)), m = R.i(1, 3), lift = j === 0 || gapAfter[j - 1] || R.f() < 0.5;
    const base = lift ? 0 : 0.3, amps = [R.r(0.65, 1), R.r(0.55, 1), R.r(0.6, 0.95)], sp = [R.r(0.35, 0.8), R.r(0.3, 0.8), R.r(0.35, 0.75)];
    for (let i = i0; i < i1; i++) {
      const x = (i - i0) / Math.max(1, i1 - i0), h = Math.min(m - 1, Math.floor(x * m)), xh = x * m - h;
      const hump = Math.sin(Math.PI * xh) ** 0.8 * amps[h];
      env[i] = Math.max(env[i], base * (x < 0.15 ? rcos(x / 0.15) : 1) + (1 - base) * hump);
      if ((i & 31) === 0) spd[i >> 5] = sp[h] * (0.6 + 0.4 * hump);
    }
    t += L + (gapAfter[j] ? gapS : 0); if (t >= dur) break;
  }
  // smooth the pressure (4 ms) so lifts and joins never click, then fade the very ends
  let z = 0; const k = 1 - Math.exp(-1 / (0.004 * SR));
  for (let i = 0; i < n; i++) { z += (env[i] - z) * k; env[i] = z; }
  for (let i = n - 1, zz = 0; i >= 0; i--) { zz += (env[i] - zz) * k; env[i] = zz; }
  fadeEnds(env, 0.004, 0.012);
  const a = penPass(env, spd, 'liner', R, noise);
  return rmsTo(a, env, LEVEL.write);
}
// scribbling out: fast back-and-forth marker strokes (9-13 a second), each a swell of pressure and speed
function eraseSound(R, noise, dur) {
  dur = clamp(dur ?? 0.8, 0.08, 20);
  const n = Math.ceil(dur * SR), env = new Float32Array(n), spd = new Float32Array((n >> 5) + 2), f = R.r(9, 13) / SR / 2, p = R.f(), a = Math.min(0.04 * SR, n * 0.3), r = Math.min(0.08 * SR, n * 0.4);
  for (let i = 0; i < n; i++) {
    const w = Math.abs(sn(f * i + p)), e = 0.3 + 0.7 * w ** 0.7;
    env[i] = e * rcos(i / a) * rcos((n - i) / r);
    if ((i & 31) === 0) spd[i >> 5] = 0.35 + 0.6 * w;
  }
  return rmsTo(penPass(env, spd, 'marker', R, noise), env, LEVEL.erase);
}

// ---------- paper, cards and camera ----------
function tapSound(R, noise) {
  const L = 0.035, a = arr(L), f = R.r(170, 230);
  burst(a, 0, R.r(2200, 3200), 1.3, 0.0009, 1, noise, R.i(0, NM));
  const th = fill(L, (t) => Math.sin(TAU * f * t) * rcos(t / 0.0012) * Math.exp(-t / 0.006));
  return fadeEnds(mixdown(L, [a, 1], [th, 0.55]), 0.0004, 0.006);
}
// a sticky note slapped down: a papery slap, a crisp edge, the card settling, a soft desk thump
function popSound(R, noise) {
  const L = 0.17, slap = arr(L), crisp = arr(L), flap = arr(L), f0 = R.r(115, 150); let p = 0;
  burst(slap, 0, R.r(1300, 1900), 0.7, R.r(0.012, 0.018), 1, noise, R.i(0, NM));
  burst(crisp, 0.0005, R.r(4200, 5600), 1.2, 0.004, 1, noise, R.i(0, NM));
  burst(flap, R.r(0.012, 0.022), R.r(1800, 2600), 0.9, 0.007, 1, noise, R.i(0, NM));
  const thump = fill(L, (t) => { p += (TAU * f0 * (1 + 0.5 * Math.exp(-t / 0.01))) / SR; return Math.sin(p) * rcos(t / 0.0015) * Math.exp(-t / 0.03); });
  return fadeEnds(mixdown(L, [slap, 1], [crisp, 0.32], [flap, 0.35], [thump, 0.55]), 0.0004, 0.02);
}
// the camera glides: band-passed air sweeping up and back down while it pans across, plus a faint high air layer
function swooshSound(R, noise, dur) {
  dur = clamp(dur ?? 0.6, 0.15, 4);
  const N = Math.ceil(dur * SR), aL = new Float32Array(N), aR = new Float32Array(N), fL = SVF(400, 0.6), fR = SVF(400, 0.6), hL = SVF(3200, 0.7), hR = SVF(3200, 0.7);
  const oL = R.i(0, NM), oR = R.i(0, NM), o2 = R.i(0, NM), o3 = R.i(0, NM), lo = R.r(300, 420), hi = R.r(1500, 2100), pk = 0.55, pan0 = R.sign() * 0.55;
  for (let i = 0; i < N; i++) {
    const k = i / N, up = k < pk, s = up ? Math.sin(((k / pk) * Math.PI) / 2) : Math.cos((((k - pk) / (1 - pk)) * Math.PI) / 2);
    if ((i & 15) === 0) { const fc = lo * (hi / lo) ** s; fL.set(fc, 0.6); fR.set(fc * 1.06, 0.6); }
    const env = up ? rcos(k / pk) ** 1.4 : rcos((1 - k) / (1 - pk)) ** 1.2, [gl, gr] = panGains(pan0 * (1 - 2 * k));
    aL[i] = (fL.run(noise[(oL + i) & NM]).bp + 0.22 * hL.run(noise[(o2 + i) & NM]).hp) * env * gl;
    aR[i] = (fR.run(noise[(oR + i) & NM]).bp + 0.22 * hR.run(noise[(o3 + i) & NM]).hp) * env * gr;
  }
  return [aL, aR];
}
// paper rustle: the sheet's swish through the air, crinkles (denser in the middle), a low whomp and a soft settle
function pageSound(R, noise, dur) {
  dur = clamp(dur ?? 1.2, 0.3, 4);
  const N = Math.ceil(dur * SR), aL = new Float32Array(N), aR = new Float32Array(N), fL = SVF(600, 0.5), fR = SVF(600, 0.5), lw = SVF(280, 0.6), lh = SVF(90, 0.7);
  const oL = R.i(0, NM), oR = R.i(0, NM), o3 = R.i(0, NM), lo = R.r(500, 700), hi = R.r(2000, 2800), pk = R.r(0.35, 0.45);
  for (let i = 0; i < N; i++) {
    const k = i / N, up = k < pk, s = up ? Math.sin(((k / pk) * Math.PI) / 2) : Math.cos((((k - pk) / (1 - pk)) * Math.PI) / 2);
    if ((i & 15) === 0) { const fc = lo * (hi / lo) ** s; fL.set(fc, 0.5); fR.set(fc * 1.08, 0.5); }
    const env = up ? rcos(k / pk) : rcos((1 - k) / (1 - pk)) ** 1.5, low = lh.run(lw.run(noise[(o3 + i) & NM]).lp).hp * 1.6 * env;
    aL[i] = (fL.run(noise[(oL + i) & NM]).bp * 0.55 + low) * env; aR[i] = (fR.run(noise[(oR + i) & NM]).bp * 0.55 + low) * env;
  }
  const crL = new Float32Array(N), crR = new Float32Array(N), nC = Math.round(dur * R.r(80, 120));
  for (let j = 0; j < nC; j++) {
    const u = (R.f() + R.f() + R.f()) / 3, t = u * dur * 0.92, g = R.r(0.15, 1) ** 2, pan = R.r(-0.7, 0.7), [gl, gr] = panGains(pan), f = R.r(2000, 7000), tau = R.r(0.0003, 0.0014), off = R.i(0, NM);
    burst(crL, t, f, 1.3, tau, g * gl, noise, off); burst(crR, t, f, 1.3, tau, g * gr, noise, off);
  }
  const st = arr(dur), ts = dur * R.r(0.74, 0.84); burst(st, ts, R.r(1300, 1800), 0.7, 0.012, 1, noise, R.i(0, NM));
  const k1 = 1 / Math.max(1e-9, peakOf(aL, aR)), k2 = 0.7 / Math.max(1e-9, peakOf(crL, crR)), k3 = 0.35 / Math.max(1e-9, peakOf(st));
  for (let i = 0; i < N; i++) { aL[i] = aL[i] * k1 + crL[i] * k2 + st[i] * k3; aR[i] = aR[i] * k1 + crR[i] * k2 + st[i] * k3 * 0.9; }
  fadeEnds(aL, 0.005, 0.03); fadeEnds(aR, 0.005, 0.03);
  return [aL, aR];
}
// a marker cap pulled off: a soft suction pop, the plastic click (a short ring), then a lighter tick as it clears
function capSound(R, noise) {
  const L = 0.14, click = arr(L), f1 = R.r(2100, 2600), f2 = R.r(380, 460), f3 = R.r(150, 190), t2 = R.r(0.045, 0.075); let p = 0;
  burst(click, 0.004, R.r(3400, 4200), 1.6, 0.0007, 1, noise, R.i(0, NM));
  burst(click, 0.004 + t2, R.r(3600, 4600), 1.6, 0.0006, 0.45, noise, R.i(0, NM));
  const ring = fill(L, (t) => { const a = t - 0.004, b = a - t2; let v = 0; if (a > 0) v += (Math.sin(TAU * f1 * a) * Math.exp(-a / 0.005) + 0.6 * Math.sin(TAU * f2 * a) * Math.exp(-a / 0.004)) * rcos(a / 0.0004); if (b > 0) v += 0.4 * Math.sin(TAU * f1 * 1.08 * b) * Math.exp(-b / 0.004) * rcos(b / 0.0004); return v; });
  const pop = fill(L, (t) => { p += (TAU * f3 * (1 + 0.4 * Math.exp(-t / 0.006))) / SR; return Math.sin(p) * rcos(t / 0.002) * Math.exp(-t / 0.012); });
  return fadeEnds(mixdown(L, [click, 1], [ring, 0.55], [pop, 0.4]), 0.0005, 0.01);
}
// a soft bright chime: a bell-ish note (1, 2, 3 and a faint 5.4 partial), quick attack, ~1 s tail
function dingSound(f) {
  f = clamp(f, 200, 4000); const L = 1.1;
  return fill(L, (t) => rcos(t / 0.0015) * rcos((L - t) / 0.1) * (Math.sin(TAU * f * t) * Math.exp(-t / 0.42) + 0.26 * Math.sin(TAU * 2 * f * t) * Math.exp(-t / 0.16) + 0.1 * Math.sin(TAU * 3.01 * f * t) * Math.exp(-t / 0.08) + 0.05 * Math.sin(TAU * 5.4 * f * t) * Math.exp(-t / 0.03)));
}
// pen sounds: target RMS of the pressed part at speed 0.5 (scribble scales with speed); the rest: peak level
const LEVEL = { scribble: 0.0137, write: 0.0166, erase: 0.02, tap: 0.025, pop: 0.18, swoosh: 0.075, page: 0.14, cap: 0.085, ding: 0.15 };
const PEN = new Set(['scribble', 'write', 'tap', 'erase', 'cap']);
// list: events already checked (0 <= t < duration) and sorted by time
function renderEvents(B, list, opts, seed, noise, keyRoot) {
  const sfxG = opts.sfxGain ?? 1, penG = sfxG * (opts.drawGain ?? 1), warned = new Set();
  for (const e of list) {
    const ty = e.type, t = e.t, g = (e.gain ?? 1) * (PEN.has(ty) ? penG : sfxG), R = RNG(ty, e.i ?? `t${Math.round(t * 1000)}`, seed);
    if (!(g > 0)) continue;
    switch (ty) {
      case 'scribble': place(B, scribbleSound(R, noise, e.dur, e.tool, e.speed), t, g, e.pan ?? R.r(-0.16, 0.16)); break;
      case 'write': place(B, writeSound(R, noise, e.dur, e.chars, e.text), t, g, e.pan ?? R.r(-0.14, 0.14)); break;
      case 'erase': place(B, eraseSound(R, noise, e.dur), t, g, e.pan ?? R.r(-0.14, 0.14)); break;
      case 'tap': place(B, norm(LEVEL.tap, tapSound(R, noise)), t, g, e.pan ?? R.r(-0.15, 0.15)); break;
      case 'cap': place(B, norm(LEVEL.cap, capSound(R, noise)), t, g, e.pan ?? R.r(-0.3, 0.3)); break;
      case 'pop': place(B, norm(LEVEL.pop, popSound(R, noise)), t, g, e.pan ?? R.r(-0.2, 0.2)); break;
      case 'ding': { const f = e.f ?? MIDI(e.note ?? keyRoot); place(B, norm(LEVEL.ding, dingSound(f)), t, g, e.pan ?? 0); break; }
      case 'swoosh': { const [l, r] = swooshSound(R, noise, e.dur); norm(LEVEL.swoosh, l, r); place(B, l, t, g, 0, r); break; }
      case 'page': { const [l, r] = pageSound(R, noise, e.dur); norm(LEVEL.page, l, r); place(B, l, t, g, 0, r); break; }
      default: if (!warned.has(ty)) { warned.add(ty); console.warn(`sketchnote audio: unknown event type "${ty}" (skipped)`); }
    }
  }
  return list.length;
}

// ---------- music instruments (drawn into a bus { L, R, n } sample by sample) ----------
// slow tape wow + flutter (pitch) and the e-piano's stereo tremolo, one value per 16 samples of absolute time
function modTables(len, seed, wowAmt) {
  const m = (len >> 4) + 2, wow = new Float32Array(m), trem = new Float32Array(m), R = RNG('wow', seed), p1 = R.f(), p2 = R.f(), p3 = R.f();
  for (let k = 0; k < m; k++) { const t = (k * 16) / SR; wow[k] = 1 + wowAmt * (0.0011 * sn(0.53 * t + p1) + 0.0004 * sn(5.7 * t + p2)); trem[k] = sn(4.1 * t + p3); }
  return { wow, trem };
}
// electric piano: 1:1 FM (bright attack mellowing out), a slightly detuned second tine for warmth, an inharmonic
// attack 'tine' ping, two-stage decay, damper release at the end of `dur`, stereo tremolo
function epiano(B, t, f, o, MT) {
  const vel = o.vel ?? 0.7, hold = Math.max(0.05, o.dur ?? 1), rel = 0.13, g = (o.gain ?? 0.05) * (0.55 + 0.45 * vel);
  const tau = clamp(2.2 * Math.sqrt(220 / f), 0.5, 3.4), life = Math.min(hold + rel, tau * 6.9), i0 = Math.round(t * SR), n = Math.min(Math.ceil(life * SR), B.n - i0);
  if (n <= 0) return;
  const [gl, gr] = panGains(o.pan ?? 0), dep = o.trem ?? 0.22, df = f / SR, tine = 0.1 * vel * vel, I0 = 0.5 + 1.5 * vel, I1 = 0.15 + 0.25 * vel, at = 0.0025 * SR, hN = hold * SR, rN = rel * SR;
  const dA = Math.exp(-1 / (tau * SR)), dF = Math.exp(-1 / (0.2 * SR)), dI = Math.exp(-1 / (0.3 * SR)), dT = Math.exp(-1 / (0.022 * SR));
  let pc = 0, pd = 0.3, pt = 0, eA = 1, eF = 1, eI = 1, eT = 1;
  for (let i = 0; i < n; i++) {
    const k = i0 + i, w = k >= 0 ? MT.wow[k >> 4] : 1;
    if (k >= 0) {
      const I = (I1 + (I0 - I1) * eI) / TAU, body = sn(pc + I * sn(pc)) + 0.4 * sn(pd + 0.8 * I * sn(pd)) + tine * eT * sn(pt);
      let env = (i < at ? i / at : 1) * (0.7 * eA + 0.3 * eF);
      if (i > hN) env *= 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (i - hN) / rN));
      const v = body * env * g, s = MT.trem[k >> 4] * dep;
      B.L[k] += v * gl * (1 + s); B.R[k] += v * gr * (1 - s);
    }
    pc += df * w; pd += df * 1.0023 * w; pt += df * 6.98 * w; eA *= dA; eF *= dF; eI *= dI; eT *= dT;
  }
  B.used = true;
}
// round upright-style bass: sine + quickly fading 2nd-4th harmonics, a finger thump, a hair sharp at the attack
function upright(B, t, f, o, MT, noise) {
  const vel = o.vel ?? 0.8, hold = Math.max(0.06, o.dur ?? 0.5), rel = 0.07, g = (o.gain ?? 0.16) * (0.7 + 0.3 * vel);
  const i0 = Math.round(t * SR), n = Math.min(Math.ceil((hold + rel) * SR), B.n - i0); if (n <= 0) return;
  const df = f / SR, at = 0.004 * SR, hN = hold * SR, rN = rel * SR, lp = SVF(900, 0.7), off = o.noff ?? 0, [gl, gr] = panGains(o.pan ?? 0);
  const d1 = Math.exp(-1 / (1.6 * SR)), d2 = Math.exp(-1 / (0.22 * SR)), d3 = Math.exp(-1 / (0.09 * SR)), dP = Math.exp(-1 / (0.03 * SR)), dN = Math.exp(-1 / (0.007 * SR));
  let p = 0, e1 = 1, e2 = 1, e3 = 1, eP = 1, eN = 1;
  for (let i = 0; i < n; i++) {
    const k = i0 + i, w = k >= 0 ? MT.wow[k >> 4] : 1, th = lp.run(noise[(off + i) & NM]).lp * eN * 0.5;
    if (k >= 0) {
      const v = sn(p) + 0.42 * e2 * sn(2 * p) + 0.2 * e3 * sn(3 * p) + 0.07 * e3 * sn(4 * p);
      let env = (i < at ? i / at : 1) * (0.6 + 0.4 * e2) * e1;
      if (i > hN) env *= 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (i - hN) / rN));
      const x = (v + th) * env * g; B.L[k] += x * gl; B.R[k] += x * gr;
    }
    p += df * w * (1 + 0.006 * eP); e1 *= d1; e2 *= d2; e3 *= d3; eP *= dP; eN *= dN;
  }
  B.used = true;
}
// marimba: bar partials 1, 3.93 and 9.2 (the upper ones die fast), a soft mallet knock
function marimba(B, t, f, o, noise) {
  const vel = o.vel ?? 0.8, g = (o.gain ?? 0.06) * (0.5 + 0.5 * vel), tau = clamp(0.55 * (523 / f) ** 0.7, 0.16, 1.2);
  const i0 = Math.round(t * SR); if (i0 < 0) return;
  const n = Math.min(Math.ceil(Math.min(2.2, tau * 6) * SR), B.n - i0); if (n <= 0) return;
  const [gl, gr] = panGains(o.pan ?? 0), df = f / SR, a2 = 0.3 * vel, a3 = 0.1 * vel * vel, at = 0.0008 * SR, lp = SVF(2600, 0.8), off = o.noff ?? 0, tail = Math.min(480, n);
  const d1 = Math.exp(-1 / (tau * SR)), d2 = Math.exp(-1 / (tau * 0.2 * SR)), d3 = Math.exp(-1 / (tau * 0.06 * SR)), dN = Math.exp(-1 / (0.0012 * SR));
  let e1 = 1, e2 = 1, e3 = 1, eN = 1;
  for (let i = 0; i < n; i++) {
    const x = i * df;
    let v = e1 * sn(x) + a2 * e2 * sn(3.93 * x) + a3 * e3 * sn(9.2 * x) + lp.run(noise[(off + i) & NM]).lp * eN * 0.3 * vel;
    v *= (i < at ? i / at : 1) * (i > n - tail ? (n - i) / tail : 1) * g;
    B.L[i0 + i] += v * gl; B.R[i0 + i] += v * gr;
    e1 *= d1; e2 *= d2; e3 *= d3; eN *= dN;
  }
  B.used = true;
}
// plucked nylon string (Karplus-Strong with a fractional delay): the ukulele-style strums in 'bright'
function pluck(B, t, f, o, noise) {
  const vel = o.vel ?? 0.6, g = (o.gain ?? 0.04) * vel, ring = Math.max(0.1, o.dur ?? 0.8), i0 = Math.round(t * SR); if (i0 < 0) return;
  const n = Math.min(Math.ceil((ring + 0.06) * SR), B.n - i0); if (n <= 0) return;
  const D = SR / f - 0.5, N = Math.floor(D), fr = D - N, M = N + 4, y = new Float32Array(M), loss = 0.001 ** (1 / (f * Math.max(0.3, ring * 1.4))), lp = SVF(clamp(f * 6, 800, 5000), 0.6), off = o.noff ?? 0, P = Math.ceil(SR / f), [gl, gr] = panGains(o.pan ?? 0), fo = Math.round(0.06 * SR);
  let w = 0;
  for (let i = 0; i < n; i++) {
    let r1 = w - N; if (r1 < 0) r1 += M; let r2 = r1 - 1; if (r2 < 0) r2 += M; let r3 = r2 - 1; if (r3 < 0) r3 += M;
    const a = y[r1], b = y[r2], c = y[r3], d1 = a + (b - a) * fr, d2 = b + (c - b) * fr;
    const ex = i < P ? lp.run(noise[(off + i) & NM]).lp * Math.sin((Math.PI * i) / P) : 0;
    const v = loss * 0.5 * (d1 + d2) + ex; y[w] = v; w++; if (w >= M) w = 0;
    const out = v * g * (i > n - fo ? (n - i) / fo : 1);
    B.L[i0 + i] += out * gl; B.R[i0 + i] += out * gr;
  }
  B.used = true;
}
// felt piano: five slightly stretched partials (muted top), two strings beating on the fundamental, a felt thump,
// an early drop then a long decay; held by the pedal until the end of `dur`
function felt(B, t, f, o, noise) {
  const vel = o.vel ?? 0.5, hold = Math.max(0.1, o.dur ?? 2), rel = 0.35, g = (o.gain ?? 0.05) * (0.45 + 0.55 * vel);
  const i0 = Math.round(t * SR); if (i0 < 0) return;
  const tau = clamp(3.2 * (261.6 / f) ** 0.55, 0.9, 6), n = Math.min(Math.ceil(Math.min(hold + rel, tau * 5) * SR), B.n - i0); if (n <= 0) return;
  const K = 5, Bk = 0.00025 * (f / 261.6), fk = new Float64Array(K), ak = new Float64Array(K), dk = new Float64Array(K), ek = new Float64Array(K).fill(1), br = 0.3 + 0.55 * vel;
  for (let k = 0; k < K; k++) { const h = k + 1; fk[k] = (h * f * Math.sqrt(1 + Bk * h * h)) / SR; ak[k] = h === 1 ? 1 : (br ** (h - 1)) / h; dk[k] = Math.exp(-1 / ((tau / (1 + 0.8 * k)) * SR)); }
  const df2 = (f * 1.00055) / SR, at = 0.002 * SR, hN = hold * SR, rN = rel * SR, lp = SVF(520, 0.7), off = o.noff ?? 0, [gl, gr] = panGains(o.pan ?? 0);
  const dF = Math.exp(-1 / (0.35 * SR)), dN = Math.exp(-1 / (0.006 * SR));
  let eF = 1, eN = 1;
  for (let i = 0; i < n; i++) {
    let v = 0.5 * ek[0] * sn(i * df2);
    for (let k = 0; k < K; k++) { v += ak[k] * ek[k] * sn(i * fk[k]); ek[k] *= dk[k]; }
    v = v * (0.62 + 0.38 * eF) + lp.run(noise[(off + i) & NM]).lp * eN * 0.6 * vel;
    let env = i < at ? i / at : 1; if (i > hN) env *= 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (i - hN) / rN));
    const x = v * env * g; B.L[i0 + i] += x * gl; B.R[i0 + i] += x * gr;
    eF *= dF; eN *= dN;
  }
  B.used = true;
}
// a soft pad note (from terminal-news's synth voice): oscillators -> slowly moving low-pass -> ADSR -> pan
const OSC = { sine: 0, sawtooth: 1, square: 2, triangle: 3 };
function blep(t, dt) { if (t < dt) { t /= dt; return t + t - t * t - 1; } if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; } return 0; }
function voice(B, t, o) {
  const a = Math.max(0.0005, o.a ?? 0.01), g = o.gain ?? 0.1, rel = Math.max(0.001, o.r ?? 0.1), dur = Math.max(0.01, o.dur);
  const i0 = Math.round(t * SR), n = Math.min(Math.ceil((dur + rel) * SR), B.n - i0); if (n <= 0 || i0 < 0) return;
  const names = o.types || ['sawtooth'], K = names.length, types = new Int32Array(K), mix = new Float64Array(K), dt = new Float64Array(K), ph = new Float64Array(K);
  for (let k = 0; k < K; k++) { types[k] = OSC[names[k]] ?? 1; mix[k] = (o.mix || [])[k] ?? 1; dt[k] = (o.f * 2 ** (((o.det || [])[k] ?? 0) / 1200)) / SR; }
  const q = o.q ?? 0.7, cut = o.cut ?? 2000, flt = SVF(cut, q), [gl, gr] = panGains(o.pan ?? 0), s = o.s ?? 0.8, d = Math.max(0.001, Math.min(o.d ?? 0.2, dur - a - 0.002));
  for (let i = 0; i < n; i++) {
    const tt = i / SR; let x = 0;
    for (let k = 0; k < K; k++) {
      const p = ph[k], w = dt[k]; let v;
      switch (types[k]) { case 0: v = sn(p); break; case 1: v = 2 * p - 1 - blep(p, w); break; case 2: v = (p < 0.5 ? 1 : -1) + blep(p, w) - blep(p >= 0.5 ? p - 0.5 : p + 0.5, w); break; default: v = 1 - 4 * Math.abs(p - 0.5); }
      x += mix[k] * v; const np = p + w; ph[k] = np >= 1 ? np - 1 : np;
    }
    const env = tt < a ? tt / a : tt < a + d ? 1 + ((s - 1) * (tt - a)) / d : tt < dur ? s : s * Math.max(0, 1 - (tt - dur) / rel);
    const v = flt.run(x).lp * env * g; B.L[i0 + i] += v * gl; B.R[i0 + i] += v * gr;
  }
  B.used = true;
}
// sidechain-style pumping: the bus dips by `depth` at each time (kicks) and recovers with time constant tau
function pumpBus(B, times, depth = 0.4, att = 0.012, tau = 0.1) {
  for (let j = 0; j < times.length; j++) {
    const i0 = Math.round(times[j] * SR), i1 = Math.min(B.n, j + 1 < times.length ? Math.round(times[j + 1] * SR) : i0 + Math.round(0.9 * SR));
    for (let i = Math.max(0, i0); i < i1; i++) { const x = (i - i0) / SR, k = 1 - depth * (x < att ? x / att : Math.exp(-(x - att) / tau)); B.L[i] *= k; B.R[i] *= k; }
  }
}
// seeded noise impulse response: exponential decay to -60 dB at rt60, darker as it decays, optional early taps
function makeIR(ac, sec, rt60, key, damp = 0.55, pre = 0.012, early = null) {
  const n = Math.ceil(sec * SR), ir = ac.createBuffer(2, n, SR), p0 = Math.round(pre * SR);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c), R = RNG('ir', key, c); let lp = 0;
    for (let i = p0; i < n; i++) { const t = (i - p0) / SR, x = (R.f() * 2 - 1) * Math.exp((-6.9 * t) / rt60); lp += (x - lp) * (1 - damp * Math.min(1, 0.3 + t / rt60)); d[i] = lp; }
    if (early) for (const [ms, g] of early) { const j = Math.round((ms * (c ? 1.13 : 1) * SR) / 1000); if (j < n) d[j] += g * (c ? 0.9 : 1); }
  }
  return ir;
}
// drums (one-shot samples, a few seeded variations each)
function kickSoft(noise, R) {
  const L = 0.5, f0 = R.r(46, 52); let p = 0;
  const body = fill(L, (t) => { p += (TAU * (f0 + 60 * Math.exp(-t / 0.03))) / SR; return Math.sin(p) * rcos(t / 0.002) * Math.exp(-t / 0.16) * clamp((L - t) / 0.06); });
  const click = arr(L), lp = SVF(1300, 0.7), off = R.i(0, NM); for (let i = 0; i < 300; i++) click[i] = lp.run(noise[(off + i) & NM]).lp * Math.exp(-i / (0.0018 * SR)) * rcos(i / 24);
  return mixdown(L, [body, 1], [click, 0.12]);
}
function rimSample(noise, R) {
  const L = 0.09, a = arr(L), f1 = R.r(480, 560), f2 = R.r(1250, 1450);
  burst(a, 0, R.r(1900, 2500), 1.8, 0.0022, 1, noise, R.i(0, NM));
  const tone = fill(L, (t) => (Math.sin(TAU * f1 * t) * Math.exp(-t / 0.012) + 0.5 * Math.sin(TAU * f2 * t) * Math.exp(-t / 0.006)) * rcos(t / 0.0005));
  return fadeEnds(mixdown(L, [a, 1], [tone, 0.8]), 0, 0.006);
}
function brushSample(noise, R, len, att, tau) {
  const bp = SVF(R.r(3800, 5200), 0.55), hp = SVF(1500, 0.7), off = R.i(0, NM);
  return norm(1, fill(len, (t, i) => { bp.run(noise[(off + i) & NM]); hp.run(bp.bp); return hp.hp * rcos(t / att) ** 1.5 * Math.exp(-Math.max(0, t - att) / tau) * clamp((len - t) / 0.01); }));
}
function clapSample(noise, R) {
  const L = 0.22, a = arr(L), f = R.r(1100, 1400);
  for (let j = 0; j < 4; j++) burst(a, j * R.r(0.008, 0.011), f * R.r(0.95, 1.05), 1.3, 0.0016, 0.8, noise, R.i(0, NM));
  burst(a, 0.032, f * 0.92, 0.9, 0.05, 0.75, noise, R.i(0, NM));
  return fadeEnds(norm(1, a), 0, 0.01);
}
function shakerSample(noise, R) {
  const L = 0.085, hp = SVF(R.r(6200, 7400), 0.7), off = R.i(0, NM);
  return norm(1, fill(L, (t, i) => { hp.run(noise[(off + i) & NM]); return hp.hp * rcos(t / 0.006) ** 2 * Math.exp(-Math.max(0, t - 0.006) / 0.022) * clamp((L - t) / 0.008); }));
}

// ---------- harmony + the plan ----------
// chords: bass root and chord tones in semitones from the key's home note (voiced by voice-leading below)
const CH = {
  Imaj9: { r: 0, t: [4, 7, 11, 2] }, Imaj7: { r: 0, t: [0, 4, 7, 11] }, I: { r: 0, t: [0, 4, 7] },
  ii9: { r: 2, t: [5, 9, 0, 4] }, ii7: { r: 2, t: [2, 5, 9, 0] }, iii7: { r: 4, t: [7, 11, 2, 4] },
  IVmaj9: { r: 5, t: [9, 0, 4, 7] }, IVmaj7: { r: 5, t: [5, 9, 0, 4] }, IV: { r: 5, t: [5, 9, 0] },
  V13: { r: 7, t: [5, 9, 11, 4] }, V9sus4: { r: 7, t: [5, 9, 0, 2] }, V7sus4: { r: 7, t: [7, 0, 2, 5] }, V: { r: 7, t: [7, 11, 2] }, Vsus4: { r: 7, t: [7, 0, 2] }, V7: { r: 7, t: [5, 7, 11, 2] },
  vi9: { r: 9, t: [0, 4, 7, 11] }, vi7: { r: 9, t: [9, 0, 4, 7] }, vi: { r: 9, t: [9, 0, 4] },
};
// close-position voicings of the pitch classes inside [lo, hi]; pick the one nearest the previous voicing
function voicings(pcs, lo, hi) {
  const s = [...new Set(pcs.map(pc12))].sort((a, b) => a - b), out = [];
  for (let r = 0; r < s.length; r++) for (let base = lo; base < lo + 12; base++) {
    if (pc12(base) !== s[r]) continue;
    const v = [base]; for (let k = 1; k < s.length; k++) { const pc = s[(r + k) % s.length]; let m = v[v.length - 1] + 1; while (pc12(m) !== pc) m++; v.push(m); }
    if (v[v.length - 1] <= hi) out.push(v);
  }
  return out;
}
function lead(prev, pcs, lo, hi) {
  const c = voicings(pcs, lo, hi); if (!c.length) return voicings(pcs, lo, hi + 12)[0];
  const mid = (lo + hi) / 2, mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
  let best = c[0], bs = Infinity;
  for (const v of c) { const sc = prev && prev.length === v.length ? v.reduce((a, m, i) => a + Math.abs(m - prev[i]), 0) : Math.abs(mean(v) - (prev ? mean(prev) : mid)) * 2; if (sc < bs - 1e-9) { bs = sc; best = v; } }
  return best;
}
// the note with pitch class pc nearest to `near`, kept inside [lo, hi]
function nearPc(pc, near, lo, hi) { let best = null; for (let m = lo; m <= hi; m++) if (pc12(m) === pc12(pc) && (best === null || Math.abs(m - near) < Math.abs(best - near))) best = m; return best ?? near; }

const MOODS = {
  study: { bpm: [78, 86], nom: 82, roots: [53, 55, 56, 57, 58, 60], home: 'Imaj9', reg: [53, 72], bass: [33, 50], bassAt: 41, verb: 0.24, rt: 2.0, lp: 7400, drive: 1.6, wow: 1, trim: 0.752, drums: true,
    progs: [{ main: ['Imaj9', 'vi9', 'ii9', 'V13'], vary: ['IVmaj9', 'V9sus4'] }, { main: ['IVmaj9', 'iii7', 'vi9', 'V13'], vary: ['ii9', 'V9sus4'] }] },
  bright: { bpm: [98, 110], nom: 104, roots: [55, 57, 58, 60, 62], home: 'I', reg: [62, 76], bass: [33, 50], bassAt: 40, verb: 0.16, rt: 1.5, lp: 11500, drive: 1.15, wow: 0.3, trim: 0.683, drums: true,
    progs: [{ main: ['I', 'vi', 'IV', 'V'], vary: ['ii7', 'V7sus4'] }, { main: ['I', 'IV', 'vi', 'V'], vary: ['IV', 'Vsus4'] }] },
  calm: { bpm: [66, 78], nom: 72, roots: [53, 55, 57, 58, 60], home: 'Imaj7', reg: [60, 76], bass: [31, 48], bassAt: 38, verb: 0.38, rt: 2.8, lp: 6800, drive: 1.1, wow: 0.6, trim: 0.965, drums: false,
    progs: [{ main: ['Imaj7', 'IVmaj7', 'vi7', 'V9sus4'], vary: ['ii7', 'V7'] }, { main: ['Imaj7', 'iii7', 'IVmaj7', 'V9sus4'], vary: ['ii7', 'V9sus4'] }] },
};
const END = 2.2; // the home chord lands this long before the end of the file and rings out
// tempo inside the mood's range so a whole number of bars (else of beats) ends exactly on the cadence; the bars are
// laid out backwards from it (bar j = 1 is the last before the home chord), 4-bar phrases counted from the end
function plan(duration, name, seed) {
  const M = MOODS[name], R = RNG('plan', name, seed), prog = M.progs[R.i(0, M.progs.length - 1)], root = M.roots[R.i(0, M.roots.length - 1)];
  const Tc = Math.max(0, duration - END), nom = M.nom + R.r(-1.5, 1.5), [lo, hi] = M.bpm;
  let bpm = nom, best = Infinity;
  const fit = (unit) => { for (let k = Math.max(1, Math.floor((Tc * lo) / unit)); k <= Math.ceil((Tc * hi) / unit); k++) { const b = (unit * k) / Tc; if (b >= lo - 1e-9 && b <= hi + 1e-9 && Math.abs(b - nom) < best) { best = Math.abs(b - nom); bpm = b; } } };
  if (Tc > 0.5) { fit(240); if (best === Infinity) fit(60); }
  const beat = 60 / bpm, bar = beat * 4, nBefore = Math.ceil(Tc / bar - 1e-6), bars = [];
  for (let j = nBefore; j >= 1; j--) {
    const p = (4 - (j % 4)) % 4, k = Math.floor((j - 1) / 4), vary = k % 2 === 1 && p >= 2;
    bars.push({ t: Tc - j * bar, j, p, k, chord: vary ? prog.vary[p - 2] : prog.main[p] });
  }
  // voice-leading through the whole piece, then the home chord
  let prev = null, pb = M.bassAt;
  for (const b of bars) { const ch = CH[b.chord]; b.v = lead(prev, ch.t.map((x) => root + x), M.reg[0], M.reg[1]); prev = b.v; b.bass = nearPc(root + ch.r, pb, M.bass[0], M.bass[1]); pb = b.bass; }
  const home = CH[M.home], cadV = lead(prev, home.t.map((x) => root + x), M.reg[0], M.reg[1]), cadBass = nearPc(root, pb, M.bass[0], M.bass[1]);
  const drumsFrom = (bars.find((b) => b.t >= bar * 0.9 - 1e-6) || { t: Infinity }).t;
  return { M, name, bpm, beat, bar, Tc, bars, root, cadV, cadBass, drumsFrom, duration };
}
export function musicPlan(duration, opts = {}) {
  const want = opts.mood ?? 'study', name = MOODS[want] ? want : 'study', P = plan(Math.max(0, Number(duration) || 0), name, String(opts.seed ?? 'sn'));
  const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  return { mood: want === 'none' ? 'none' : name, bpm: +P.bpm.toFixed(3), beat: P.beat, bar: P.bar, cadence: P.Tc, key: `${NAMES[pc12(P.root)]} major`, bars: P.bars.map((b) => ({ t: +b.t.toFixed(4), chord: b.chord })) };
}

// ---------- the three moods ----------
const swung = (beat, sw) => (t0, k) => t0 + Math.floor(k / 2) * beat + (k % 2 ? beat * sw : 0);
const COMP = [[[0, 3, 0.78], [3, 5, 0.6]], [[0, 5, 0.8], [5, 3, 0.56]], [[0, 2, 0.76], [2, 2, 0.5], [4, 4, 0.66]]];
const KPAT = [[[0, 1], [3, 0.5], [5, 0.7]], [[0, 1], [4, 0.65]], [[0, 1], [3, 0.55], [4, 0.45]]];
function studyMusic(c) {
  const { T, D, MT, noise, seed, beat, bar, bars, Tc, cadV, cadBass, drumsFrom, duration } = c, t8 = swung(beat, 0.6);
  const KICK = [0, 1, 2].map((v) => kickSoft(noise, RNG('kick', v, seed))), RIM = [0, 1, 2].map((v) => rimSample(noise, RNG('rim', v, seed)));
  const SWISH = [0, 1].map((v) => brushSample(noise, RNG('swish', v, seed), 0.5, 0.07, 0.12)), TAPB = [0, 1, 2, 3].map((v) => brushSample(noise, RNG('btap', v, seed), 0.09, 0.004, 0.022));
  const kicks = [], hum = (R) => R.r(-0.005, 0.005);
  for (let bi = 0; bi < bars.length; bi++) {
    const B = bars[bi], nx = bars[bi + 1], t0 = B.t, Rb = RNG('sbar', B.j, seed), Rp = RNG('sphr', B.k, seed), pat = COMP[Rp.i(0, COMP.length - 1)];
    // e-piano comping: the bar's chord, slightly rolled, re-struck once or twice
    for (const [pos, ln, vel] of pat) {
      const ts = t8(t0, pos), te = pos + ln >= 8 ? t0 + bar : t8(t0, pos + ln), vv = vel * Rb.r(0.92, 1.06), roll = Rb.r(0.006, 0.014);
      B.v.forEach((m, q) => epiano(T, ts + q * roll + hum(Rb), MIDI(m), { vel: vv * (q === B.v.length - 1 ? 1.05 : 0.95), dur: te - ts - q * roll - 0.02, pan: (q / (B.v.length - 1) - 0.5) * 0.5 }, MT));
    }
    if (B.k % 2 === 1 && B.p % 2 === 1 && Rb.f() < 0.75) epiano(T, t8(t0, 6), MIDI(B.v[Rb.i(1, B.v.length - 1)] + 12), { vel: 0.45, dur: beat * 0.9, pan: 0.3, gain: 0.045 }, MT);
    // upright bass: root, a fifth or octave, and a chromatic step into the next chord; walks up into the home chord
    const nextRoot = nx ? nx.bass : cadBass, fifth = B.bass + 7 <= 52 ? B.bass + 7 : B.bass - 5, bs = [];
    if (B.j === 1) bs.push([0, 3.6, B.bass, 0.9], [4, 1.8, B.bass + 2, 0.75], [6, 1.8, cadBass - 1, 0.72]);
    else {
      bs.push([0, 2.7, B.bass, 0.9]);
      if (Rb.f() < 0.6) bs.push([3, 0.9, fifth, 0.6]);
      bs.push([4, 2.4, Rb.f() < 0.3 && B.bass + 12 <= 52 ? B.bass + 12 : B.bass, 0.75]);
      if (nextRoot !== B.bass && Rb.f() < 0.55) bs.push([7, 0.9, nextRoot + (Rb.f() < 0.5 ? -1 : 1), 0.55]);
    }
    for (const [pos, ln, m, vel] of bs) upright(T, t8(t0, pos) + hum(Rb), MIDI(m), { vel, dur: Math.max(0.08, (ln / 2) * beat - 0.05), noff: Rb.i(0, NM) }, MT, noise);
    // drums: soft kick, rim on 2 and 4, a brush swish on 1 and 3 and taps on the swung off-beats; every 8 bars a break
    if (t0 >= drumsFrom - 1e-6) {
      const brk = B.k % 2 === 1 && B.p === 3, kp = KPAT[Rp.i(0, KPAT.length - 1)];
      for (const [pos, vel] of kp) { if (brk && pos >= 4) continue; const tk = t8(t0, pos); place(D, KICK[Rb.i(0, 2)], tk, 0.22 * vel); kicks.push(tk); }
      for (const pos of [2, 6]) if (!(brk && pos >= 4)) place(D, RIM[Rb.i(0, 2)], t8(t0, pos) + hum(Rb), 0.12 * Rb.r(0.9, 1.05), 0.12);
      for (const pos of [0, 4]) if (!(brk && pos >= 4)) place(D, SWISH[Rb.i(0, 1)], Math.max(0, t8(t0, pos) - 0.03), 0.06, -0.2);
      for (const pos of [1, 3, 5, 7]) if (!(brk && pos >= 4)) place(D, TAPB[Rb.i(0, 3)], t8(t0, pos), 0.075 * Rb.r(0.65, 1), 0.25);
      if (brk || B.j === 1) { place(D, RIM[0], t8(t0, 6), 0.085, 0.12); place(D, RIM[1], t8(t0, 7), 0.07, 0.12); place(D, RIM[2], t8(t0, 7) + beat * 0.22, 0.1, 0.12); }
    }
  }
  // the home chord: soft kick, rolled e-piano chord with the home note on top, the bass root rings out
  const ring = duration - Tc, top = nearPc(c.root, cadV[cadV.length - 1] + 5, cadV[cadV.length - 1] + 1, cadV[cadV.length - 1] + 12);
  if (Tc >= drumsFrom - 1e-6) { place(D, KICK[0], Tc, 0.22); kicks.push(Tc); place(D, SWISH[0], Math.max(0, Tc - 0.04), 0.07, -0.2); }
  cadV.forEach((m, q) => epiano(T, Tc + q * 0.018, MIDI(m), { vel: 0.72, dur: ring, pan: (q / (cadV.length - 1) - 0.5) * 0.5 }, MT));
  epiano(T, Tc + cadV.length * 0.018 + 0.03, MIDI(top), { vel: 0.5, dur: ring, pan: 0.2, gain: 0.045 }, MT);
  upright(T, Tc, MIDI(cadBass), { vel: 0.9, dur: ring, noff: 777 }, MT, noise);
  pumpBus(T, kicks, 0.14, 0.01, 0.12);
}
const ARPS = [[0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 1, 3, 2, 4, 3, 1], [4, 3, 2, 1, 0, 1, 2, 3], [0, 2, 4, 2, 1, 3, 5, 3]];
const ACC = [1, 0.6, 0.8, 0.6, 0.9, 0.6, 0.8, 0.65];
function brightMusic(c) {
  const { T, D, MT, noise, seed, beat, bar, bars, Tc, cadV, cadBass, drumsFrom, duration } = c, t8 = swung(beat, 0.53), hum = (R) => R.r(-0.004, 0.004);
  const KICK = [0, 1].map((v) => kickSoft(noise, RNG('kick', v, seed))), CLAP = [0, 1, 2].map((v) => clapSample(noise, RNG('clap', v, seed))), SHK = [0, 1, 2, 3].map((v) => shakerSample(noise, RNG('shk', v, seed)));
  const kicks = [], uv = (v) => v.map((m) => (m > 69 ? m - 12 : m)).sort((a, b) => a - b);
  for (let bi = 0; bi < bars.length; bi++) {
    const B = bars[bi], nx = bars[bi + 1], t0 = B.t, Rb = RNG('bbar', B.j, seed), Rp = RNG('bphr', B.k, seed), pat = ARPS[Rp.i(0, ARPS.length - 1)];
    const tones = [...B.v, ...B.v.map((m) => m + 12)].slice(0, 6);
    // marimba arpeggio on the eighths, now and then a sixteenth pickup into the next bar
    for (let s = 0; s < 8; s++) {
      if (s && Rb.f() < 0.07) continue;
      marimba(T, t8(t0, s) + hum(Rb), MIDI(tones[pat[s] % tones.length]), { vel: ACC[s] * Rb.r(0.86, 1), pan: s % 2 ? 0.25 : -0.2, noff: Rb.i(0, NM) }, noise);
      if (s === 7 && Rb.f() < 0.25) marimba(T, t8(t0, 7) + beat * 0.25, MIDI(tones[(pat[7] + 1) % tones.length]), { vel: 0.5, pan: 0.2, noff: Rb.i(0, NM) }, noise);
    }
    // light down-strums on 1 and 3 (after the intro)
    if (t0 >= drumsFrom - 1e-6) for (const pos of [0, 4]) uv(B.v).forEach((m, q) => pluck(T, t8(t0, pos) + q * 0.012 + hum(Rb), MIDI(m), { vel: pos ? 0.45 : 0.55, dur: beat * 1.7, pan: -0.32, noff: Rb.i(0, NM) }, noise));
    // bouncy bass: short notes with octave pops, a step into the next chord
    const nextRoot = nx ? nx.bass : cadBass, up = (m) => (m > 55 ? m - 12 : m);
    for (const [pos, iv, vel] of [[0, 0, 0.95], [1, 12, 0.5], [3, 7, 0.68], [4, 0, 0.85], [5, 12, 0.5], [6, 7, 0.62]]) upright(T, t8(t0, pos) + hum(Rb), MIDI(up(B.bass + iv)), { vel, dur: beat * 0.3, noff: Rb.i(0, NM), gain: 0.15 }, MT, noise);
    if (nextRoot !== B.bass && Rb.f() < 0.5) upright(T, t8(t0, 7), MIDI(nextRoot - 1), { vel: 0.55, dur: beat * 0.28, noff: Rb.i(0, NM), gain: 0.15 }, MT, noise);
    // percussion: soft kick on 1 (and 3), light claps on 2 and 4, shaker sixteenths; a little break every 8 bars
    if (t0 >= drumsFrom - 1e-6) {
      const brk = B.k % 2 === 1 && B.p === 3;
      for (const [pos, v] of [[0, 1], [4, 0.55]]) { const tk = t8(t0, pos); place(D, KICK[Rb.i(0, 1)], tk, 0.2 * v); kicks.push(tk); }
      for (const pos of brk ? [2, 6, 7] : [2, 6]) place(D, CLAP[Rb.i(0, 2)], t8(t0, pos) + hum(Rb), 0.1 * Rb.r(0.9, 1.05), 0.1);
      for (let s = 0; s < 16; s++) { if (brk && s >= 12) break; const ts = t0 + (s * beat) / 4 + (s % 2 ? beat * 0.02 : 0); place(D, SHK[s % 4], ts, (s % 4 === 2 ? 0.06 : 0.032) * Rb.r(0.8, 1.1), 0.3); }
    }
  }
  // the home chord: marimba chord with the home note on top, a full strum, the bass root
  const ring = duration - Tc, top = cadV[0] + 12;
  if (Tc >= drumsFrom - 1e-6) { place(D, KICK[0], Tc, 0.2); kicks.push(Tc); }
  [...cadV, top].forEach((m, q) => marimba(T, Tc + q * 0.014, MIDI(m), { vel: 0.85, pan: (q / cadV.length - 0.5) * 0.5, noff: 1000 + q * 997 }, noise));
  uv(cadV).forEach((m, q) => pluck(T, Tc + q * 0.014, MIDI(m), { vel: 0.6, dur: Math.min(ring, 1.8), pan: -0.32, noff: 3000 + q * 991 }, noise));
  upright(T, Tc, MIDI(cadBass), { vel: 0.9, dur: ring, noff: 777, gain: 0.15 }, MT, noise);
  pumpBus(T, kicks, 0.1, 0.01, 0.1);
}
const CARPS = [[0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 1, 3, 2, 4, 3, 2], [0, 1, 2, 4, 3, 2, 1, 2]];
function calmMusic(c) {
  const { T, noise, seed, beat, bar, bars, Tc, cadV, cadBass, duration } = c, t8 = swung(beat, 0.5), hum = (R) => R.r(-0.006, 0.006);
  for (const B of bars) {
    const t0 = B.t, Rb = RNG('cbar', B.j, seed), Rp = RNG('cphr', B.k, seed), pat = CARPS[Rp.i(0, CARPS.length - 1)], tones = [...B.v, B.v[0] + 12];
    // left hand: the low root, then its fifth or octave, held by the pedal to the end of the bar
    felt(T, t0 + hum(Rb), MIDI(B.bass), { vel: 0.5, dur: bar + 0.05, pan: -0.15, gain: 0.075, noff: Rb.i(0, NM) }, noise);
    if (Rb.f() < 0.7) felt(T, t8(t0, 1), MIDI(B.bass + (Rb.f() < 0.5 ? 7 : 12)), { vel: 0.32, dur: bar - beat / 2, pan: -0.1, gain: 0.05, noff: Rb.i(0, NM) }, noise);
    // right hand: a broken chord in eighths with a few rests, every note held to the end of the bar
    for (let s = 0; s < 8; s++) {
      if (s && Rb.f() < 0.12) continue;
      const ts = t8(t0, s) + hum(Rb);
      felt(T, ts, MIDI(tones[pat[s] % tones.length]), { vel: (s % 2 ? 0.32 : 0.42) * Rb.r(0.9, 1.08), dur: t0 + bar - ts + 0.05, pan: 0.05 + (pat[s] / tones.length - 0.5) * 0.4, gain: 0.045, noff: Rb.i(0, NM) }, noise);
    }
    // pad an octave below the right hand
    B.v.forEach((m, q) => voice(T, t0, { f: MIDI(m - 12), dur: bar, types: ['triangle', 'sine'], mix: [1, 0.6], det: [-4, 5], a: 0.9, d: 0.8, s: 0.85, r: 1.2, cut: 800, q: 0.5, gain: 0.022, pan: (q / (B.v.length - 1) - 0.5) * 0.7 }));
  }
  // the home chord: low root + fifth, a slow roll up through the chord to the home note, the pad on the tonic
  const ring = duration - Tc, roll = [cadBass, cadBass + 7, ...cadV, cadV[0] + 12];
  roll.forEach((m, q) => felt(T, Tc + q * 0.07, MIDI(m), { vel: q < 2 ? 0.5 : 0.4, dur: ring, pan: (q / (roll.length - 1) - 0.5) * 0.5, gain: q < 2 ? 0.07 : 0.045, noff: 2000 + q * 1009 }, noise));
  cadV.forEach((m, q) => voice(T, Tc, { f: MIDI(m - 12), dur: Math.max(0.2, ring - 1), types: ['triangle', 'sine'], mix: [1, 0.6], det: [-4, 5], a: 0.6, d: 0.8, s: 0.85, r: 1, cut: 800, q: 0.5, gain: 0.022, pan: (q / (cadV.length - 1) - 0.5) * 0.7 }));
}
const MAKE = { study: studyMusic, bright: brightMusic, calm: calmMusic };

// the music dips a little under the paper effects so they land without the limiter squashing them
const DUCK = { page: [null, 3], swoosh: [null, 2], pop: [0.12, 1.5], ding: [0.3, 1.5] };
function duckCurve(len, events) {
  let g = null;
  for (const e of events) {
    const Dk = DUCK[e.type]; if (!Dk) continue;
    g = g || new Float32Array(len).fill(1);
    const dur = Dk[0] ?? clamp(e.dur ?? (e.type === 'page' ? 1.2 : 0.6), 0.05, 4), depth = 10 ** (-Dk[1] / 20), i0 = Math.round((e.t - 0.015) * SR), i1 = Math.round((e.t + dur) * SR), i2 = i1 + Math.round(0.25 * SR);
    for (let i = Math.max(0, i0); i < Math.min(len, i2); i++) { const k = i < i0 + 720 ? (i - i0) / 720 : i < i1 ? 1 : 1 - (i - i1) / (i2 - i1), v = 1 - (1 - depth) * k; if (v < g[i]) g[i] = v; }
  }
  return g;
}
// Draws the mood into AudioBuffers (tape saturation in JS), then: tones -> reverb -> wet; (tones + drums) + wet ->
// high-pass -> tape low-pass -> voice-room dip -> trim -> fade -> dest. Every point where signals add up has at most
// 2 inputs: Chrome adds a node's inputs in an order that can change between runs, and 3+ float inputs added in
// another order differ in the last bits.
function buildMusic(ac, dest, len, P, opts, seed, noise, events) {
  const { M, duration } = P;
  const bus = () => { const b = ac.createBuffer(2, len, SR); return { b, L: b.getChannelData(0), R: b.getChannelData(1), n: len, used: false }; };
  const c = { ...P, noise, seed, T: bus(), D: M.drums ? bus() : null, MT: modTables(len, seed, M.wow) };
  MAKE[P.name](c);
  if (M.drive > 1) { const dr = M.drive; for (const a of [c.T.L, c.T.R]) for (let i = 0; i < len; i++) { let x = a[i] * dr; x = x > 3 ? 3 : x < -3 ? -3 : x; a[i] = (x * (27 + x * x)) / (27 + 9 * x * x) / dr; } }
  const dk = duckCurve(len, events);
  if (dk) for (const B of [c.T, c.D]) if (B && B.used) for (let i = 0; i < len; i++) { B.L[i] *= dk[i]; B.R[i] *= dk[i]; }
  const src = (B) => { const s = ac.createBufferSource(); s.buffer = B.b; s.start(0); return s; };
  const tones = src(c.T), verb = ac.createConvolver(), wet = ac.createGain(), s1 = ac.createGain(), s2 = ac.createGain();
  const hp = ac.createBiquadFilter(), tape = ac.createBiquadFilter(), eq = ac.createBiquadFilter(), trim = ac.createGain(), fade = ac.createGain();
  verb.buffer = makeIR(ac, M.rt * 1.2, M.rt, `${P.name}|${seed}`); wet.gain.value = M.verb; trim.gain.value = M.trim;
  hp.type = 'highpass'; hp.frequency.value = 34; hp.Q.value = 0.7;
  tape.type = 'lowpass'; tape.frequency.value = M.lp; tape.Q.value = 0.6;
  eq.type = 'peaking'; eq.frequency.value = 1500; eq.Q.value = 0.75; eq.gain.value = -4.5;
  tones.connect(verb); verb.connect(wet);
  tones.connect(s1); if (c.D && c.D.used) src(c.D).connect(s1);
  s1.connect(s2); wet.connect(s2);
  s2.connect(hp); hp.connect(tape); tape.connect(eq); eq.connect(trim); trim.connect(fade); fade.connect(dest);
  const g = Math.max(0, opts.musicGain ?? 1), fi = clamp(opts.fadeIn ?? 0.8, 0.001, duration / 2), fo = clamp(opts.fadeOut ?? 2, 0.001, duration / 2);
  fade.gain.setValueAtTime(0, 0); fade.gain.linearRampToValueAtTime(g, fi);
  if (duration - fo > fi + 0.002) { const cv = new Float32Array(65); for (let k = 0; k <= 64; k++) cv[k] = g * (0.5 + 0.5 * Math.cos((Math.PI * k) / 64)); fade.gain.setValueCurveAtTime(cv, duration - fo, fo); }
  else { fade.gain.setValueAtTime(g, Math.max(fi, duration - fo)); fade.gain.linearRampToValueAtTime(0, duration); }
}

// ---------- master: limiter, edge fades, WAV ----------
// look-ahead peak limiter: gain falls ~1.5 ms before a peak over the ceiling and recovers over ~120 ms
function limit(L, R, n, ceil) {
  const g = new Float32Array(n); let low = 1;
  for (let i = 0; i < n; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]), p = a > b ? a : b; g[i] = p > ceil ? ceil / p : 1; if (g[i] < low) low = g[i]; }
  if (low >= 1) return 1;
  const kA = 1 - Math.exp(-1 / (0.0015 * SR)), kR = 1 - Math.exp(-1 / (0.12 * SR));
  for (let i = n - 2; i >= 0; i--) { const v = g[i + 1] + (1 - g[i + 1]) * kA; if (v < g[i]) g[i] = v; }
  for (let i = 1; i < n; i++) { const v = g[i - 1] + (1 - g[i - 1]) * kR; if (v < g[i]) g[i] = v; }
  for (let i = 0; i < n; i++) { L[i] *= g[i]; R[i] *= g[i]; }
  return low;
}
function edgeFade(L, R, n) {
  const a = Math.min(n, Math.round(0.004 * SR)), b = Math.min(n, Math.round(0.012 * SR));
  for (let i = 0; i < a; i++) { const k = i / a; L[i] *= k; R[i] *= k; }
  for (let i = 0; i < b; i++) { const k = i / b, j = n - 1 - i; L[j] *= k; R[j] *= k; }
}
function encodeWav(L, R, n) {
  const bytes = new Uint8Array(44 + n * 4), v = new DataView(bytes.buffer);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  ws(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); ws(8, 'WAVE'); ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, n * 4, true);
  let nan = 0;
  const q = (x) => { if (x !== x) { nan++; return 0; } return Math.round((x > 1 ? 1 : x < -1 ? -1 : x) * 32767); };
  for (let i = 0, o = 44; i < n; i++, o += 4) { v.setInt16(o, q(L[i]), true); v.setInt16(o + 2, q(R[i]), true); }
  lastStats.nan = nan;
  return base64(bytes);
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(u8) {
  const A = new Uint8Array(64); for (let i = 0; i < 64; i++) A[i] = B64.charCodeAt(i);
  const n = u8.length, out = new Uint8Array(Math.ceil(n / 3) * 4); let o = 0, i = 0;
  for (; i + 2 < n; i += 3) { const x = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2]; out[o++] = A[x >> 18]; out[o++] = A[(x >> 12) & 63]; out[o++] = A[(x >> 6) & 63]; out[o++] = A[x & 63]; }
  if (i < n) { const two = i + 1 < n, x = (u8[i] << 16) | ((two ? u8[i + 1] : 0) << 8); out[o++] = A[x >> 18]; out[o++] = A[(x >> 12) & 63]; out[o++] = two ? A[(x >> 6) & 63] : 61; out[o++] = 61; }
  return new TextDecoder('latin1').decode(out);
}

export async function renderScore(duration, opts = {}, events = []) {
  const T0 = performance.now();
  opts = opts || {};
  duration = Math.max(0, Number(duration) || 0);
  const n = Math.ceil(duration * SR), len = Math.max(1, n), seed = String(opts.seed ?? 'sn');
  const want = opts.mood ?? 'study', mood = want === 'none' || want === false ? 'none' : MOODS[want] ? want : 'study';
  if (mood !== want && want !== false && want !== 'none') console.warn(`sketchnote audio: unknown mood "${want}", using study`);
  const ac = new OfflineAudioContext(2, len, SR), noise = noiseTable(seed);
  const list = (Array.isArray(events) ? events : []).map((e, idx) => ({ e, idx, t: e ? Number(e.t) : NaN }))
    .filter((x) => Number.isFinite(x.t) && x.t >= 0 && x.t < duration).sort((a, b) => a.t - b.t || a.idx - b.idx).map((x) => ({ ...x.e, t: x.t }));
  const P = plan(duration, mood === 'none' ? 'study' : mood, seed), keyRoot = nearPc(P.root, 81, 76, 87);
  if (mood !== 'none' && duration > 0.05) buildMusic(ac, ac.destination, len, P, opts, seed, noise, list);
  const T1 = performance.now();
  // effects: drawn sample by sample into one AudioBuffer, played dry + a touch of small-room (desk) reverb (2-input sum)
  const fxb = ac.createBuffer(2, len, SR), FX = { L: fxb.getChannelData(0), R: fxb.getChannelData(1), n: len, used: false };
  const nEv = renderEvents(FX, list, opts, seed, noise, keyRoot);
  if (FX.used) {
    const s = ac.createBufferSource(), room = ac.createConvolver(), wet = ac.createGain(), sum = ac.createGain();
    s.buffer = fxb; room.buffer = makeIR(ac, 0.3, 0.22, `room|${seed}`, 0.5, 0.002, [[4, 0.45], [7, 0.32], [11, 0.25], [17, 0.16], [24, 0.1]]); wet.gain.value = 0.1;
    s.connect(sum); s.connect(room); room.connect(wet); wet.connect(sum); sum.connect(ac.destination); s.start(0);
  }
  const T2 = performance.now();
  const out = await ac.startRendering();
  const T3 = performance.now();
  const L = out.getChannelData(0), R = out.getChannelData(1);
  const peakBefore = peakOf(L, R), limiterMinGain = limit(L, R, len, CEIL);
  edgeFade(L, R, n);
  const wav = encodeWav(L, R, n);
  Object.assign(lastStats, { mood, events: nEv, bpm: +P.bpm.toFixed(3), cadence: +P.Tc.toFixed(3), key: pc12(P.root), bars: P.bars.length, peakBefore, limiterMinGain, musicMs: Math.round(T1 - T0), fxMs: Math.round(T2 - T1), renderMs: Math.round(T3 - T2), totalMs: Math.round(performance.now() - T0) });
  return wav;
}
