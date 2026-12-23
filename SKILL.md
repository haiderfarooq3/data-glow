---
name: "data-glow"
description: "Make a narrated (or music-only) 'data over the years' chart video from one real dataset: a near-black screen where a glowing line draws itself left to right with a bright tip, the area under it fills with a hatched colour gradient, the y axis rescales smoothly as the numbers grow, a big year counter and a running total count up, a serif accent line names the moment, callouts land on the dates where the data really jumps, a soft glow rises from the bottom as the values climb, and a tiny footnote carries the source and the caveats; captions follow the voice word by word. Free and local: Canvas 2D in headless Chromium, Phonon or Kokoro voice, whisper.cpp word timing, ffmpeg, music made in code. 9:16 and 16:9 from the same piece. Use for 'how X grew over the years' Shorts, data stories, milestones in numbers, or when the user asks for a glowing chart, data-over-time or 'number goes up' video. Real data only: every piece names its primary source."
argument-hint: "[topic + dataset] [9:16 | 16:9]"
---

# data-glow

You make 25-90 s chart videos about ONE real series (monthly or yearly), told on a dark screen. The playhead moves through the data in step with the narration: the line draws, the counters run, and the y axis grows with the numbers so the curve always fills the frame. A hook can show the whole chart first and then cut back to the start.

Everything runs through `bin/data-glow.mjs` in this skill folder. Call it `DG="node <this skill dir>/bin/data-glow.mjs"`. Pieces live in the user's project, e.g. `<project>/pieces/<name>/`.

## 0. Setup check
`$DG doctor` checks Node, ffmpeg, Playwright + Chromium, whisper-cli + model and the narrator, and prints the fix for anything missing. No Phonon yet? `$DG voice --setup` installs it once (free, Python 3.9 or newer). The older Kokoro voices are optional: set `KOKORO_PY` to a Python that has `kokoro-onnx` and `soundfile` if `python` on PATH doesn't.

## 1. Data first (hard rules)
- Only real data from a named primary source (a national statistics office, NASA, NOAA, NIST, the World Bank, FRED, Our World in Data, an official archive). Download it free, without an API key or an account, into `<piece>/data/`, and write `data/SOURCE.md`: the exact URL or query, the date you downloaded it, and what each column means.
- Put the source and the years in the on-screen `footnote`, plus what the numbers do NOT count (candidates, revisions, rejected records...).
- An event callout goes only where the dated data really shows something (the check fails a callout on a date with no spike unless you mark it `"spike": false` as a milestone), and the event's date must come from a real source too.
- Never imply that one thing caused another because two lines move together. Say what isn't measured.

## 2. Script + voice (narrated pieces)
- 10-14 lines for a 45-60 s Short, about 3 words a second. Hook first: the end number, a jump, or a surprising old number. Check every claim against two reliable sources (the dataset counts as one for its own numbers) and keep a source list.
- Digits in `text`, the spoken form in `say` when the narrator would misread them. `voice/script.json`: `{ "lead": 0.5, "tail": 2.3, "lines": [{ "id": "hook", "text": "...", "say": "...", "after": 0.3 }] }`.
- `$DG new <project>/pieces/<name>` copies the music-only starter (`--from exoplanets` copies the full narrated example). Then `$DG voice <piece> [--voice Preston] [--speed 1.15]`; read the `align: N/M words heard` line (aim for 90%+), reword misheard words, give lines over ~3.5 words/s `"speed": 1.0` and redo them with `--only id1,id2`.
- **The narrator** is Phonon, a small voice model that runs on the CPU and reads English only. The default here is `Preston` at speed 1.15: steady and clear, so every number lands. Others: `Miles` (drops low and comes back up: stories, twists, how things work), `Juniper` (a warm woman's voice: gentle and personal stories), `Sterling` (a showman: old newsreels, ads), `Micah` (bright and quick: light, funny videos). Pick one with `--voice`, or put `"voice": "Juniper"` at the top of script.json; a line can have its own `"voice"` and `"speed"`. Phonon reads a year the way people say it (1849 is "eighteen forty-nine"); for a count, write 1,849 with the comma.
- **One line again:** `--only id1` keeps the voice of the lines around it, and `--seed 2` gives another reading. Put `"seed": 2` on that line in script.json to keep that reading when the whole script is read again.
- **Kokoro** still reads when a script or `--voice` names a Kokoro voice (`am_michael`, `af_heart`, `bm_george` ...), with `--engine kokoro`, when a line isn't in English (Kokoro then reads it with English sounds), and when Phonon isn't installed.
- Music-only: leave out the voice, set `"duration": 30` in piece.json; the playhead then runs evenly from the first to the last period and holds for `holdEnd` (2.4 s).

## 3. piece.json
```json
{ "formats": ["9:16", "16:9"], "fps": 30, "palette": "nova",
  "series": "In one chart", "headline": "Planets found around other stars*",
  "data": { "file": "data/planets.csv", "date": "disc_pubdate", "agg": "count", "period": "month", "start": "1992-01", "end": "2026-12" },
  "show": "cumulative", "yMin": 5,
  "counter": { "label": ["Planets found", "since 1992"] },
  "accent": { "text": "{n} new planets that year", "one": "1 new planet that year", "last": "{n} so far this year", "period": "year" },
  "axis": { "title": "Confirmed planets, running total" },
  "events": [ { "date": "2014-03", "label": "715 IN ONE DAY", "sub": "Kepler, NASA, Feb 2014" } ],
  "endCallout": { "label": "{v}", "sub": "confirmed by Dec 6, 2026" },
  "footnote": "*Source, what is counted, the dates, what is not counted.",
  "texture": ["faint background words that fit the topic"],
  "music": { "mood": "calm" }, "musicDb": -8 }
```
- `data`: CSV or JSON; `date` column as YYYY, YYYY-MM or YYYY-MM-DD; `value` column (omit to count rows); `agg` `count` | `sum` | `mean` | `last`; `period` `month` | `year`; optional `filter` `{ "column": "value" }`; `window` for rolling sums (default 12 months).
- `show`: the line = `cumulative` (running total), `rolling` (sum of the last `window` periods, like 'per 12 months') or `period` (each month or year on its own). The big counter is always the running total.
- `palette`: `nova` (cool grey to blue, violet and pink), `ember` (warm grey to gold and red-orange), `aurora` (grey to teal and lime), `ice`; override any colour in `"colors"` (`stops` = the gradient). `gradientAt` sets where the stops sit along the x axis.
- Other options: `year: false` hides the year counter, `valueFormat: "compact"` (12.3K), `axis.format: "plain"`, `axis.yearStep`, `headroom` (1.1), `axisSpeed` (0.16), `lookAhead` (0.35 s), `glow` (1), `areaAlpha` (0.3), `textureAlpha` (0.034), `tipLabel: false`, `endCallout: false`, `calloutHold` (5 s), `fadeIn` (0.2 s or false), `fadeOut: false`, `captions: false` or `{ "maxChars": 22, "maxWords": 5 }`, `layout: { "9:16": { ...positions } }`.

## 4. story.js (narrated timing)
`const { track, note, sound } = window.DG;`
- `track(when, date, { cut })`: where the playhead is at a moment. `when` = seconds, `'line'`, `'line:word'`, `'line:word:2'` (2nd time), `'line:end'`, each with an optional `+0.2` / `-0.15`; `date` = `'YYYY-MM'` (or `'YYYY'`), `'start'` or `'end'`. Between keys the playhead moves smoothly and never backwards; `{ cut: true }` jumps there at once (with a quick dip), e.g. `track(0, 'end'); track('first', '1992-01', { cut: true })` shows the finished chart during the hook, then rebuilds it.
- To make a jump land on a word: a key on the month before just ahead of the word, then a key on the jump month on the next word. A callout appears when the line reaches its date.
- `note(when, text, { date, until })` replaces the accent line (small date label + serif line) from `when` until `until`.
- `sound(when, 'ding' | 'swoosh' | 'pop' | 'tap', { gain })` adds a sound; callouts and cuts already get one.

## 5. Check, then export
- `$DG still <piece> 1.0,6.5,17,33 sheet.png --scale 0.25 --cols 4` (or `shots` / `late` / `early`), and `--format 16:9`. Look at the sheets: the hook frame, each jump, the end.
- `$DG check <piece> [--format 16:9] [--all]` prints the data range, total, events with their times and the cut times, and must say `text: PASS` and `deterministic: true` in each format. It fails text outside the safe zone (9:16: y 0.08-0.80, x 0.05-0.95, left of 0.86 in the lower half), captions over text, overlapping labels, unknown words in `when`, events outside the data or on dates with no spike, and frames that differ between two renders.
- `$DG export <piece> out.mp4 [--format 16:9]`: 1080x1920 or 1920x1080, 30 fps, H.264 + AAC at about -14 LUFS (music ducked under the voice), `out.srt` from the word times; the frame cache is deleted.
- You can't hear the mix: run whisper on the final MP4 and say so; ask the user to listen once.

## 6. Deliver
Give the MP4 and SRT paths, the stills sheet, the check result, the data source with its download date, the weakest moment and the claim list with sources. Never post anywhere without the user's go-ahead.

## Gotchas
- Numbers in the data change (archives update, stats get revised): put the download date in the footnote or the end callout, and say 'more than' in the voice.
- A narrated number from a press release can differ a little from the dataset's count for the same month (later corrections). Say which is which; don't mix them in one label.
- A step series (a running total with big one-month batches) reads best with `show: "cumulative"`; noisy monthly data reads best as `rolling`.
- Deterministic only: no `Math.random()` or the clock in story.js.
- Original look only: our own palettes, fonts (Geist, Instrument Serif) and series names. Don't copy another creator's series name, badge, handle or watermark.
