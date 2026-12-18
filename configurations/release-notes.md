# Release Notes

## v0.3.1

- **Added Yue2-3B Support**: Added Yue2-3B music generation model support with hub/sampling configs, extended shared types, and reworked ChatPanel and MusicSamplingDialog UI.
- **Improved Music Prompting**: Added family-aware LLM system prompts and music-mode prompt/lyrics sequencing; tightened ACE-Step 1.5 lyric_gen prompt against preamble and code-block output.
- **Improved Music Input Persistence**: Persist music style prompt and resolved music inputs per session for restore and copy-and-apply.
- **Refined Composer**: Added enhance-busy visual feedback on composer inputs; removed debug preview flag from application.json.
- **Fixed CI**: Fixed GitHub Pages deploy failing on duplicate github-pages artifacts after re-runs.
