#!/usr/bin/env node
// data-glow renderer: still frames, checks and the final export, all through headless Chromium (GPU when available).
//   node tools/render.mjs still  <piece> <t1,t2,..|shots|late> <out.png> [--format 9:16|16:9] [--scale 0.4] [--cols N]
//   node tools/render.mjs check  <piece> [--format F]
//   node tools/render.mjs export <piece> [out.mp4] [--format F] [--workers 3] [--keep-frames]
// Adapted from sketchnote's and terminal-news's render.mjs (MIT, Haider Farooq).
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(SKILL, 'package.json'));
const { chromium } = require('playwright');
const GPU_ARGS = process.platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']
  : process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=vulkan', '--enable-features=Vulkan', '--enable-gpu', '--ignore-gpu-blocklist'];

const argv = process.argv.slice(2), cmd = argv[0];
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const flag = (k) => argv.includes('--' + k);
const VALUED = new Set(['--format', '--scale', '--workers', '--cols']);
const pos = []; for (let i = 0; i < argv.length; i++) { if (VALUED.has(argv[i])) { i++; continue; } if (!argv[i].startsWith('--')) pos.push(argv[i]); }
const PIECE_DIR = path.resolve(pos[1] || '.');
if (!fs.existsSync(path.join(PIECE_DIR, 'piece.json'))) { console.error(`no piece.json in ${PIECE_DIR}`); process.exit(2); }
const PIECE = JSON.parse(fs.readFileSync(path.join(PIECE_DIR, 'piece.json'), 'utf8'));
const FORMAT = opt('format', (PIECE.formats || ['9:16'])[0]);

async function open(srv, browser, w = 1080, h = 1920) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [page ${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => console.log('  [page error]', e.message));
  await page.goto(`http://127.0.0.1:${srv.port}/engine/page.html?export=1&format=${encodeURIComponent(FORMAT)}`);
  await page.waitForFunction(() => window.READY || window.LOAD_ERROR, null, { timeout: 120000 });
  const err = await page.evaluate(() => window.LOAD_ERROR || null);
  if (err) throw new Error('page failed to load: ' + err);
  return page;
}
async function start() {
  const srv = await serve({ '/engine/': path.join(SKILL, 'engine'), '/piece/': PIECE_DIR });
  const browser = await chromium.launch({ args: flag('no-gpu') ? [] : GPU_ARGS });
  return { srv, browser, done: async () => { await browser.close(); await srv.close(); } };
}
async function gpuName(page) { return page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return 'none'; const e = gl.getExtension('WEBGL_debug_renderer_info'); return String(e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); }); }
// encode from a CPU-side copy so the output canvas is never read back in a loop
const frameB64 = (page, t, type = 'image/png', q = 0.95) => page.evaluate(([tt, ty, qq]) => { window.renderFrame(tt); const src = document.getElementById('c'); if (!window.__encC) { window.__encC = document.createElement('canvas'); window.__encC.width = src.width; window.__encC.height = src.height; window.__encX = window.__encC.getContext('2d', { willReadFrequently: true }); } window.__encX.drawImage(src, 0, 0); return window.__encC.toDataURL(ty, qq).split(',')[1]; }, [t, type, q]);

if (cmd === 'still') {
  // times: '1,3.5,7', 'shots' (60% into every shot) or 'late' (90% into every shot); --cols N wraps the sheet
  const spec = String(pos[2] || '1'); const outPng = path.resolve(pos[3] || path.join(PIECE_DIR, 'look.png')), scale = Number(opt('scale', '0.4')), cols0 = Number(opt('cols', '0'));
  const E = await start();
  const page = await open(E.srv, E.browser);
  const meta = await page.evaluate(() => window.TIMELINE);
  console.log(`gpu: ${await gpuName(page)} | ${meta.width}x${meta.height} ${meta.duration.toFixed(2)}s, ${meta.shots.length} shots`);
  const frac = spec === 'late' ? 0.9 : spec === 'early' ? 0.15 : 0.6;
  const times = spec === 'shots' || spec === 'late' || spec === 'early' ? meta.shots.map((s) => +(s.t0 + (s.t1 - s.t0) * frac).toFixed(2)) : spec.split(',').map(Number);
  const labels = times.map((t) => { const s = meta.shots.filter((q) => q.t0 <= t).pop(); return `${t.toFixed(2)}s ${s ? s.key : ''}`; });
  const cols = cols0 || times.length;
  const b64 = await page.evaluate(async ([ts, sc, cols, labels]) => {
    const src = document.getElementById('c'), w = Math.round(src.width * sc), h = Math.round(src.height * sc), pad = 8, rows = Math.ceil(ts.length / cols);
    const strip = document.createElement('canvas'); strip.width = cols * (w + pad) + pad; strip.height = rows * (h + pad + 34) + pad; const x = strip.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, strip.width, strip.height); x.font = '600 20px Arial'; x.fillStyle = '#222';
    ts.forEach((t, i) => { const cx = pad + (i % cols) * (w + pad), cy = pad + Math.floor(i / cols) * (h + pad + 34); window.renderFrame(t); x.drawImage(src, cx, cy, w, h); x.fillText(labels[i], cx + 4, cy + h + 24); });
    return strip.toDataURL('image/png').split(',')[1];
  }, [times, scale, cols, labels]);
  fs.writeFileSync(outPng, Buffer.from(b64, 'base64'));
  console.log('wrote', outPng);
  await E.done();
} else if (cmd === 'check') {
  const E = await start();
  const page = await open(E.srv, E.browser);
  const meta = await page.evaluate(() => window.TIMELINE), lay = await page.evaluate(() => window.LAYOUT);
  const W = meta.width, H = meta.height, wide = W > H, issues = [];
  console.log(`gpu: ${await gpuName(page)} | ${W}x${H} ${meta.duration.toFixed(2)}s, ${meta.shots.length} voice lines, ${meta.chunks} caption chunks${meta.estimated ? ' (voice ESTIMATED: run voice first)' : ''}`);
  console.log(`data: ${lay.points} periods ${lay.range.join(' to ')}, total ${lay.total}, ${lay.events.length} events (${lay.events.map((e) => `${e.date} at ${e.t}s`).join(', ')}), playhead reaches the end at ${lay.tEnd}s${lay.cuts.length ? `, cuts at ${lay.cuts.map((c) => c.toFixed(2)).join(', ')}s` : ''}`);
  for (const m of lay.issues) issues.push(m);
  // safe zones: the Shorts UI covers the top ~8%, the bottom ~20% and the right edge of the lower half of a 9:16 frame
  const safe = wide ? { x0: W * 0.04, x1: W * 0.96, y0: H * 0.04, y1: H * 0.96 } : { x0: W * 0.05, x1: W * 0.95, xLow: W * 0.86, yLow: H * 0.45, y0: H * 0.08, y1: H * 0.8 };
  const hit = (a, b) => a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
  const inter = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  let n = 0, skipped = 0;
  for (let t = 0.05; t < meta.duration; t += 0.2) {
    const r = await page.evaluate((tt) => window.textBoxes(tt), t); n++;
    if (r.moving) { skipped++; continue; }
    const boxes = r.boxes, at = `${t.toFixed(2)}s ${r.shot}`, cap = boxes.find((b) => b.kind === 'caption'), texts = boxes.filter((b) => b.kind !== 'caption');
    for (const b of boxes) {
      const x1 = safe.xLow && b.y + b.h > safe.yLow ? safe.xLow : safe.x1;
      if (b.x < safe.x0 - 0.5 || b.x + b.w > x1 + 0.5 || b.y < safe.y0 - 0.5 || b.y + b.h > safe.y1 + 0.5) issues.push(`${at}: ${b.kind} "${b.text}" outside the safe zone`);
    }
    if (cap) for (const b of texts) if (hit(b, cap)) issues.push(`${at}: caption overlaps ${b.kind} "${b.text}"`);
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) { const a = texts[i], b = texts[j], o = inter(a, b); if (o > 0.08 * Math.min(a.w * a.h, b.w * b.h)) issues.push(`${at}: text "${a.text}" overlaps "${b.text}"`); }
  }
  // determinism: the same frames rendered in a fresh page must match (block averages, 1/255 tolerance)
  const probe = [0.5, meta.duration * 0.37, meta.duration * 0.71].map((t) => Math.min(meta.duration - 0.05, t));
  const sig = (p, t) => p.evaluate((tt) => { window.renderFrame(tt); const src = document.getElementById('c'); if (!window.__sigC) { window.__sigC = document.createElement('canvas'); window.__sigC.width = src.width; window.__sigC.height = src.height; window.__sigX = window.__sigC.getContext('2d', { willReadFrequently: true }); } window.__sigX.clearRect(0, 0, src.width, src.height); window.__sigX.drawImage(src, 0, 0); const c = window.__sigC, d = window.__sigX.getImageData(0, 0, c.width, c.height).data, B = 24, out = []; for (let by = 0; by < c.height; by += B) for (let bx = 0; bx < c.width; bx += B) { let s = 0, n = 0; for (let y = by; y < Math.min(by + B, c.height); y += 2) for (let x = bx; x < Math.min(bx + B, c.width); x += 2) { const i = (y * c.width + x) * 4; s += d[i] + d[i + 1] + d[i + 2]; n += 3; } out.push(s / n); } return out; }, t);
  const h1 = []; for (const t of probe) h1.push(await sig(page, t));
  const page2 = await open(E.srv, E.browser); const h2 = []; for (const t of [...probe].reverse()) h2.unshift(await sig(page2, t));
  let worst = 0; h1.forEach((a, i) => a.forEach((v, j) => { worst = Math.max(worst, Math.abs(v - h2[i][j])); }));
  const det = worst < 0.75;
  const uniq = [...new Set(issues)];
  const showAll = flag('all');
  console.log(`text: ${uniq.length ? 'FAIL' : 'PASS'} (${n} samples)`);
  for (const u of showAll ? uniq : uniq.slice(0, 25)) console.log('  -', u);
  if (!showAll && uniq.length > 25) console.log(`  ... ${uniq.length - 25} more (--all lists every one)`);
  console.log(`deterministic: ${det} (largest block difference ${worst.toFixed(3)}/255)`);
  await E.done();
  process.exit(uniq.length || !det ? 1 : 0);
} else if (cmd === 'export') {
  const outMp4 = pos[2] ? path.resolve(pos[2]) : null, workers = Number(opt('workers', '3'));
  const RENDERS = path.join(PIECE_DIR, 'renders'), FR = path.join(PIECE_DIR, `frames-${FORMAT.replace(':', 'x')}`);
  fs.mkdirSync(RENDERS, { recursive: true }); fs.rmSync(FR, { recursive: true, force: true }); fs.mkdirSync(FR, { recursive: true });
  const E = await start();
  const first = await open(E.srv, E.browser);
  const meta = await first.evaluate(() => window.TIMELINE);
  console.log(`gpu: ${await gpuName(first)} | ${meta.width}x${meta.height}, ${meta.frames} frames @ ${meta.fps}fps (${meta.duration.toFixed(2)}s)${meta.estimated ? ' WARNING: voice estimated' : ''}`);
  const pages = [first]; for (let i = 1; i < workers; i++) pages.push(await open(E.srv, E.browser));
  const t0 = Date.now(), N = meta.frames, per = Math.ceil(N / workers); let done = 0;
  await Promise.all(pages.map(async (page, w) => {
    for (let i = w * per; i < Math.min(N, (w + 1) * per); i++) {
      const b64 = await frameB64(page, i / meta.fps, 'image/jpeg', 0.95);
      fs.writeFileSync(path.join(FR, `f${String(i).padStart(5, '0')}.jpg`), Buffer.from(b64, 'base64'));
      if (++done % 90 === 0) console.log(`  ${done}/${N} frames, ${((Date.now() - t0) / done).toFixed(0)} ms/frame`);
    }
  }));
  console.log(`frames written in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const wav = path.join(RENDERS, 'audio.wav'), score = path.join(RENDERS, 'score.wav'), voice = path.join(PIECE_DIR, 'voice', 'voice.wav');
  const sb64 = flag('no-audio') ? null : await first.evaluate(async () => await window.renderAudioWav());
  if (sb64) fs.writeFileSync(score, Buffer.from(sb64, 'base64'));
  const srt = await first.evaluate(() => window.captionsSrt());
  await E.done();
  const dur = (N / meta.fps).toFixed(3), mus = PIECE.musicDb ?? -8;
  let args;
  if (fs.existsSync(voice) && sb64) args = ['-i', score, '-i', voice, '-filter_complex', `[1:a]aresample=48000,aformat=channel_layouts=stereo,apad,asplit=2[v][k];[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=${mus}dB[s];[s][k]sidechaincompress=threshold=0.03:ratio=4:attack=30:release=500[d];[d][v]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11[o]`, '-map', '[o]'];
  else if (fs.existsSync(voice)) args = ['-i', voice, '-af', 'aresample=48000,aformat=channel_layouts=stereo,apad,loudnorm=I=-14:TP=-1.5:LRA=11'];
  else if (sb64) args = ['-i', score, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11'];
  if (args) { const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args, '-ar', '48000', '-t', dur, wav], { stdio: 'inherit' }); if (r.status !== 0) { console.error('audio mix failed'); process.exit(1); } }
  const final = path.join(RENDERS, `final-${FORMAT.replace(':', 'x')}.mp4`);
  const vargs = ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', String(meta.fps), '-i', path.join(FR, 'f%05d.jpg'), ...(args ? ['-i', wav, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k'] : []), '-c:v', 'libx264', '-preset', 'medium', '-crf', String(PIECE.crf ?? 20), '-pix_fmt', 'yuv420p', '-r', String(meta.fps), '-frames:v', String(N), '-movflags', '+faststart', final];
  const r = spawnSync('ffmpeg', vargs, { stdio: 'inherit' });
  if (r.status !== 0) { console.error('ffmpeg encode failed'); process.exit(1); }
  fs.writeFileSync(path.join(RENDERS, 'captions.srt'), srt);
  if (!flag('keep-frames')) fs.rmSync(FR, { recursive: true, force: true });
  const lufs = spawnSync('ffmpeg', ['-nostats', '-i', final, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'], { encoding: 'utf8' });
  const I = /I:\s+(-?[\d.]+) LUFS/.exec(lufs.stderr || '');
  console.log(`wrote ${final} (${(fs.statSync(final).size / 1e6).toFixed(1)} MB${I ? `, ${I[1]} LUFS` : ''}) + captions.srt in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  if (outMp4) { fs.copyFileSync(final, outMp4); fs.copyFileSync(path.join(RENDERS, 'captions.srt'), outMp4.replace(/\.mp4$/i, '.srt')); console.log('->', outMp4); }
} else {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 5).join('\n'));
}
