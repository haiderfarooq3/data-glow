# data-glow

Glowing "data over the years" chart videos, made in code from real data. A line draws itself across a dark screen with a bright tip, the area under it fills with a hatched colour gradient, the y axis grows with the numbers, a big year counter and a running total count up, callouts land on the dates where the data jumps, and a soft glow rises from the bottom as the values climb. A narrator (or just music) carries it, with word-by-word captions and a small footnote naming the source.

It is a [Claude Code](https://claude.com/claude-code) skill: give Claude a topic and a real dataset, and it checks the facts, writes the script, records the voice, times the chart to the words and renders the video. Everything is free and runs on your own computer: no API keys, no paid voices, no stock footage.

Demo Short: [We went from 2 known planets to 6,476](https://youtube.com/shorts/58-HPhUHBjU) (every planet found around another star, from NASA Exoplanet Archive data; public from December 17, 2026).

Write-up: https://haiderfarooq.dev/blog/data-glow-glowing-data-chart-videos-in-code

![Frames from the demo](docs/demo-frames.jpg)

A 540x960 preview of the first 20 seconds is in [docs/demo.mp4](docs/demo.mp4).

## What you get
- 9:16 (Shorts, Reels, TikTok) and 16:9 from the same piece, 1080p at 30 fps, H.264 + AAC at about -14 LUFS, plus an SRT caption file.
- A data kit: CSV or JSON in, monthly or yearly periods, counts, sums or means, running totals and rolling sums.
- A playhead you time to the narration (`track('feb:715', '2014-03')`), with an optional cut so the hook can show the finished chart first.
- Event callouts that the check only accepts on dates where the data really jumps.
- Four palettes, bundled open fonts, music and sounds made in code.
- A `check` step for the Shorts safe zone, captions covering text, overlapping labels, bad dates and non-deterministic frames.

## Install
Needs Node 18+, ffmpeg, Python 3.9 or newer for the narrator, and whisper.cpp with `ggml-base.en.bin`. `voice --setup` below installs the narrator, Phonon (free, about 100 MB with its model). The older Kokoro voices are optional: `pip install kokoro-onnx soundfile` plus the Kokoro model files. Music-only pieces need only Node and ffmpeg.

```bash
git clone https://github.com/haiderfarooq3/data-glow ~/.claude/skills/data-glow
cd ~/.claude/skills/data-glow && npm install && npx playwright install chromium
node bin/data-glow.mjs voice --setup
node bin/data-glow.mjs doctor
```

## Use
Ask Claude Code for "a data-glow Short on how many planets we've found around other stars" (or any real series). By hand:

```bash
DG="node ~/.claude/skills/data-glow/bin/data-glow.mjs"
$DG new pieces/exoplanets --from exoplanets   # the narrated example (NASA Exoplanet Archive data)
$DG voice pieces/exoplanets                   # Phonon voice + whisper word timing
$DG still pieces/exoplanets 1,6.5,17,33,55 sheet.png --scale 0.25 --cols 5
$DG check pieces/exoplanets                   # and --format 16:9
$DG export pieces/exoplanets exoplanets.mp4   # and --format 16:9
```
`$DG new pieces/mine` gives a music-only starter. See [SKILL.md](SKILL.md) for every option.

## Data rules
Real data only, from a named primary source, downloaded without an account or key, with the source and download date in `data/SOURCE.md` and on screen. Callouts go only where the data shows the event. The video never claims one thing caused another.

## The voice

The narrator is [Phonon](https://huggingface.co/gradium/phonon-31m-en), a small open voice model that runs on your own CPU. It reads English only. The model and its voices are Apache 2.0, so you can use them in paid work too.

- `Miles`: drops low and comes back up. For stories, twists, how things work
- `Preston` (the default here): low, steady, clear. For facts, numbers, news, documentary
- `Juniper`: a warm woman's voice. For gentle and personal stories
- `Sterling`: a showman. For old newsreels, ads
- `Micah`: bright and quick. For light, funny videos

Pick one with `--voice Preston`, or put `"voice": "Preston"` at the top of `voice/script.json`. The older Kokoro voices still work: name one (`--voice am_michael`) or add `--engine kokoro`. A script that already names a Kokoro voice keeps it. A line that isn't in English goes to Kokoro too, which reads it with English sounds.

## Tested on
- Windows 11 (Intel Iris Xe): PowerShell, Node 26, Chromium from Playwright, ffmpeg 9, Phonon and Kokoro (through `KOKORO_PY`), whisper.cpp at `~/.cache/whisper`. A 58 s Short renders in under a minute per format.
- macOS and Linux: not tested yet. Nothing in the code is Windows-only, so it should run; for the Kokoro voices, set `KOKORO_PY` if your default `python3` lacks kokoro-onnx. Reports welcome.

## Credits and licence
MIT, see [LICENSE](LICENSE). Fonts: Geist and Instrument Serif (both SIL OFL 1.1), licences in `engine/fonts`. Example data: NASA Exoplanet Archive. Details in [NOTICE.md](NOTICE.md).

Want one made for your product or channel instead? [Pick a style and say what it's for](https://haiderfarooq.dev/content?style=data-glow#start).
