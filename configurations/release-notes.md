# Release Notes

## v0.3.0

- **Added Audio Generation**: Integrated `audio.cpp` runtime for text-to-music generation.
- **Added Music Models**: Support for ACE-Step 1.5 and ACE Music sampling (text-to-audio, lyrics, and audio references).
- **Improved Music UI**: Added dedicated music sampling dialog with live duration/seed mirroring and backend override support.
- **Added Media Persistence**: Resized images and generated audio artifacts are now saved to persistent `data/media` instead of temporary directories.
- **Improved Upscaling**: Enabled `image_upscaler` across all diffusion types with session refresh after completion.
- **Improved Downloads**: Hardened split-file merge path and deduplicated hub catalog emitter.
- **Refined Composer**: Moved Generate/Preview buttons to the tools row for a cleaner interface and improved visual feedback for busy states.
- **Added LLM Integration**: Integrated Gemma 4 E4B IT LLM runtime with thinking block stripping for enhanced prompt processing.
- **Migrated LLM to Gemma 4**: Upgraded the prompt-enhancer LLM model from Gemma 3 to Gemma 4.
