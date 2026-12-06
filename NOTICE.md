# Credits

data-glow is original code by Haider Farooq (MIT, see LICENSE). The chart, the glow, the counters, the music and the sounds are all made in code; there are no images, samples or recordings in the skill.

## Fonts (bundled in engine/fonts, SIL Open Font License 1.1)
- **Geist**, Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font). Licence: engine/fonts/Geist-OFL.txt. Labels, counters, captions.
- **Instrument Serif** (regular and italic), Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif). Licence: engine/fonts/InstrumentSerif-OFL.txt. The accent line and the faint background words.

## Code
- tools/server.mjs, tools/voice.mjs, tools/align.mjs, tools/kokoro_lines.py, tools/render.mjs, engine/kit/util.js and engine/kit/audio.js come from the author's own MIT skills (sketchnote, terminal-news, toon-pov).

## Example data
- examples/exoplanets and templates/starter use data from the NASA Exoplanet Archive (https://exoplanetarchive.ipac.caltech.edu/), downloaded on 2026-12-06 (query and details in each data/SOURCE.md). "This research has made use of the NASA Exoplanet Archive, which is operated by the California Institute of Technology, under contract with the National Aeronautics and Space Administration under the Exoplanet Exploration Program."

## Tools it runs (installed separately, not bundled)
- Playwright + Chromium (Apache 2.0), ffmpeg (LGPL/GPL builds), Kokoro TTS via kokoro-onnx (Apache 2.0), whisper.cpp (MIT) with the ggml-base.en model (MIT).
