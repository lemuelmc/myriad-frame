# Release Notes

## v0.3.3

- **Added Ideogram 4.6 Dev Support**: The `ideogram_4_6_dev` diffusion family is now available with resolution presets and sampling defaults (12 steps, cfg 1.0, euler, `logit_normal` scheduler, up to 4 reference images), backed by leejet and Abiray GGUF repos requiring the FLUX.2 VAE and Qwen3-VL 8B encoder.
- **Added LLM Per-Family System Prompt Overrides**: The LLM prompt enhancer now resolves system prompts through a specificity chain — a per-family override takes precedence over the default — with new override management in Settings.
- **Refreshed sd-cli Runtime Releases**: Updated the runtime catalog to newer sd-cli releases 1292–1302, dropping superseded 1087–1094 builds.

## v0.3.2

- **Added Session Folders**: Organize chat sessions into a nested folder tree with expanded folders kept inline with their children, inline tree rename, and session export as a bundle with a manifest.
- **Added Video Frame Extraction**: Extract frames from videos with a new dialog backed by ffmpeg, supporting multiple extraction modes and improved seek precision.
- **Enabled FLF2V End Image**: The end image channel is now available for first/last-frame video generation, and unsupported high-noise sampling flags are hidden for those modes.
- **Closed Wan2.2 Gaps**: Added VACE control-video support, S2V audio frames, lightx2v LoRAs, and temporal tiling, along with rename-reference and frame-extraction fixes.
- **Migrated SeedVR2 Upscaling to DGL**: SeedVR2 now runs through the DGL backend (`-M dgl`) with 3B templates for both image and video upscaling; the temporal chunk size setting was renamed to `window_size`.
- **Unified Resize & Crop**: Resize and crop now share a single-frame model where the crop box is the output frame, with editable width/height, presets, zoom, and pan; width/height inputs no longer fight typed values.
- **Added Yue2 Score/Semantic Save Filters**: Yue2 score and semantic outputs can now be filtered on save.
- **Fixed Session Input Updates**: Fixed a structured clone failure in `setInputs` that broke saving session inputs.
- **Improved Hub Config Validation**: The catalog item `use_as` field is now optional when validating hub configuration.

## v0.3.1

- **Added Yue2-3B Support**: Added Yue2-3B music generation model support with hub/sampling configs, extended shared types, and reworked [`ChatPanel.vue`](src/renderer/src/components/ChatPanel.vue) and [`MusicSamplingDialog.vue`](src/renderer/src/components/MusicSamplingDialog.vue) UI.
- **Improved Music Prompting**: Added family-aware LLM system prompts and music-mode prompt/lyrics sequencing; tightened ACE-Step 1.5 `lyric_gen` prompt against preamble and code-block output.
- **Improved Music Input Persistence**: Persist music style prompt and resolved music inputs per session for restore and copy-and-apply.
- **Refined Composer**: Added enhance-busy visual feedback on composer inputs; removed debug preview flag from [`application.json`](configurations/application.json).
- **Fixed CI**: Fixed GitHub Pages deploy failing on duplicate `github-pages` artifacts after re-runs.

## v0.3.0

- **Added Audio Generation**: Integrated audio.cpp runtime for text-to-music generation.
- **Added Music Models**: Support for ACE-Step 1.5 and ACE Music sampling (text-to-audio, lyrics, and audio references).
- **Improved Music UI**: Added dedicated music sampling dialog with live duration/seed mirroring and backend override support.
- **Added Media Persistence**: Resized images and generated audio artifacts are now saved to persistent `data/media` instead of temporary directories.
- **Improved Upscaling**: Enabled `image_upscaler` across all diffusion types with session refresh after completion.
- **Improved Downloads**: Hardened split-file merge path and deduplicated hub catalog emitter.
- **Refined Composer**: Moved Generate/Preview buttons to the tools row for a cleaner interface and improved visual feedback for busy states.
- **Added LLM Integration**: Integrated Gemma 4 E4B IT LLM runtime with thinking block stripping for enhanced prompt processing.
- **Migrated LLM to Gemma 4**: Upgraded the prompt-enhancer LLM model from Gemma 3 to Gemma 4.

## v0.2.5

- **Add PixArt-Sigma XL-2 support (Experimental)**
- **Split-file downloads with merge and family tags**
- **Copy and apply restore for past generations (with new clipboard icon)**
- **Add friendly labels and descriptions to the model picker**
- **Add repo-level gate tags to the hub config**

## v0.2.4

- **Enable `image_upscaler` across all diffusion types and refresh session after upscale**

## v0.2.3

This version builds on `v0.2.2` with a SeedVR2 video-upscaling pass, a dedicated resize mode in the image editor, a MiniMax-H3 Image diffusion type, per-type prompt gating, and a set of targeted fixes around ADetailer model resolution, the resize inputs, and the reference-image button.

### Added

- **SeedVR2 video upscaling** — the new `seedvr_upscale` app mode maps to sd-cli's `-M vid_upscale`. Upscale a single image or a video input (a video is extracted to frames via the bundled ffmpeg before generation). New per-session rows expose the upscale factor and temporal-chunk-size, and frame extraction reports progress.
- **Resize mode** — the image editor gained a "Resize" mode that scales the entire image to a target width/height (the crop box is disabled in this mode), with an optional aspect-ratio lock and a live preview thumbnail, alongside the existing crop-only and custom-size modes.
- **MiniMax-H3 Image diffusion type** — an image-generation variant of the MiniMax-H3 family is now available, with its own sampling configuration.
- **Hub encoder path scan restriction** — encoder entries may carry an optional `path` that limits the hub scan to that folder's direct files (so every `.gguf` in it becomes a downloadable / set-default row), with `path: '/'` restricting the scan to the repo root's direct files.
- **Optional positive prompt** — types that don't need a positive prompt can now leave it blank; per-type positive-prompt gating was added to the sampling config.
- **Use generated image as input/reference** — chat previews and the lightbox gained buttons to feed a just-generated image back into the composer as an input image or a reference image.

### Improved

- **Performance flags and extra args for video upscale** — the SeedVR2 upscale branch now applies Settings → Performance flags and the free-form universal args row, which were previously dropped for those runs.
- **ADetailer model resolution** — the ADetailer detector model is now resolved correctly from disk, with a self-heal download offered when it's missing.
- **VAE folder scanning** — VAE folder scanning and frame-extraction progress were added to support the SeedVR2 upscale flow.

### Fixed

- **Resize inputs no longer fight typing** — the width/height number inputs in the resize mode no longer reset on each keystroke.
- **Image reference button** — the reference-image button's enable/disable state is now correct.
- **Preserved resize scratch files** — the `data/tmp/resize` directory is no longer wiped on every launch, so in-progress resize work survives between runs.

## v0.2.2

This version adds two new ways to steer image generation — Control Net conditioning and IP-Adapter image prompts — along with an ESRGAN image upscaler, an ADetailer detail-repair pass, a large wave of new model families (SD 1.5, Chroma, HiDream O1, Boogu Image, MiniMax-H3 video, and more), and quality-of-life improvements like session search, accessibility settings, and inline model downloads in the upscale dialog.

### Added

- **Control Net support** — attach control images to a generation so pose, edges, or other structural cues steer the result. ControlNet models are downloadable from the Hub (Settings → Models).
- **IP-Adapter** — condition a generation on one of your reference images so its subject and style influence the output, with adjustable strength.
- **Image upscaler (ESRGAN)** — upscale generated images in-app with an ESRGAN model. The Upscale dialog has inline download buttons so you can fetch upscaler models without leaving it.
- **ADetailer repair pass** — an optional YOLOv8 object-detector pass that re-renders detected faces and bodies to fix common detail artifacts. Toggle it from the composer and sampling settings, with detector options in a dedicated dialog.
- **New diffusion types** — SD 1.5, Chroma, HiDream O1 (`image_unified`), Boogu Image, and Ming Image are now available as generation families, each with their own sampling defaults and resolutions.
- **MiniMax-H3 video family** — the MiniMax-H3 video + stereo-audio model family is in the catalog, including repeatable reference audio/video channels for Ref2VA prompts.
- **New models in the Hub** — Ideogram 4, Iris 3B, Fibo 2.0 (Dev / Edit Turbo), Qwen3 VL 4B Instruct encoder/vision, Hunyuan Video 1.5, Qwen2.5-VL/byn5 glyph encoders, ERNIE Image, Mistral-3-3B-Instruct, Abiray/ideogram-4-GGUF, and nine CivitAI models.
- **Accessibility settings** — a new Settings section with font and icon size controls plus additional themes.
- **Session search** — a search box in the Sidebar filters your sessions; the Settings dialog also gained its own search.
- **Extra sd-cli arguments** — the sampling dialog has a session-only free-form row for passing extra sd-cli arguments, and model entries support a free-form model-args override.

### Improved

- **Latest sd-cli runtime** — new stable-diffusion.cpp runtime releases are available for download from Settings → Runtime.
- **Performance backend defaults** — the Performance settings' backend option now supports a custom default value.
- **Busy state across session switches** — each session now tracks its own generation busy state, so switching sessions no longer sticks or drops the in-progress indicator.
- **Generation time and resolution on preview** — image previews show total generation time, and both chat previews and the lightbox display the image's resolution.
- **Audio / latent upscaler sections** — model management surfaces audio and latent-upscaler model sections when the hub config declares them.
- **Multi-encoder families** — model families that require more than one text encoder are now supported (array-form `requires.encoder`).
- **Hub scan progress** — model dialogs show progress while the hub catalog is being scanned.
- **Toolbar icons** — toolbar buttons now use semantic SVG icons.

### Fixed

- **Overlay search clear buttons** — the clear buttons in overlay search inputs now sit inside the input itself, with accessibility fixes.
- **Prompt box during enhancement** — the prompt text area is disabled while an AI enhancement runs, so edits can't be lost mid-run.
- **ADetailer dialog layout** — checkbox labels in the ADetailer dialog no longer wrap awkwardly.
- **Upscale dialog layering** — raised the Upscale dialog's z-index so it stays above other overlays.

## v0.2.1

This version adds an AI prompt enhancer and a built-in image editor. You can now have a local language model rewrite your prompt into something richer with one click, and resize or crop images right before adding them to a session — without ever touching the original file.

### Added

- **Enhance prompts with AI** — a new Enhance button in the chat composer rewrites your current prompt into a richer, more detailed one using a local AI language model. The model and its runtime download automatically on first launch, and you can manage the model catalog, system prompt, and inference settings in Settings (Language Models and Language Inference). While an enhancement runs, the button pulses — click it again to cancel.
- **Resize and crop before adding** — when you add input or reference images, you can now edit them first in a full-screen editor: crop to any region, zoom, rotate, and pan (middle-click), pick a resolution preset, or set a custom size. Your original file is never modified, and multi-image picks are processed one at a time (Save & Next / Skip).

### Improved

- **Latest sd-cli runtime** — the bundled generation runtime is updated to the newest stable-diffusion.cpp builds (1054–1056).
- **LTX-2.5 GGUF models** — the Vantage with AI LTX-2.5 GGUF models are now correctly listed as video generation models in the catalog.
- **Enhance button feedback** — the busy indicator now uses a calmer pulse animation instead of a spinner.

### Fixed

- **Prompt box sizing** — the composer text box now resizes correctly when the prompt is changed by the app (for example, after using Enhance), so the full text is no longer clipped.

## v0.2.0

This version adds support for the newest generation of models and adds powerful new ways to create video. You can now generate short AI videos with the WAN family, produce high-quality video with LTX 2.5, and expand a picture's borders. Video output is now converted to a modern format that plays directly in the app, and the model library is organized more cleanly so files never get mixed up. A new resolution picker makes it faster to pick the right size.

### Added

- **Generate AI videos** — a new video mode (WAN support) creates short video clips from a text prompt or an image. It supports companion "expert" models for higher quality, audio tracks, control-video input, and end-image frames, with adjustable length and speed.
- **Play videos in the app** — generated videos are converted to a modern MP4 format and played inline with native controls (play, seek, volume), so you no longer have to open an external player.
- **LTX 2.5 video** — support for the LTX 2.5 video model family, which turns a text prompt or image into a high-quality video clip. It can use a companion audio model for synced sound and a latent upscaler for sharper, higher-resolution output.
- **Pick a resolution in a dialog** — a new unified resolution picker replaces the small dropdown, making it easier to browse and choose a size.

### Improved

- **Cleaner model organization** — models are now stored in a family-scoped layout with a resolution chain that checks the right file first, so different models can never overwrite or confuse each other.
- **Better model naming** — models show clear, human-readable names (including MOSS-Image-SFT), and catalog entries are matched more reliably.
- **Smaller, faster videos** — video output is automatically converted to H.264 MP4 with fast startup, so playback is smooth.

### Fixed

- **Reliable model resolution** — a wrong-family or wrong-source file can no longer be silently loaded in place of the correct model.

## v0.1.3

This version expands the kinds of models you can use and adds powerful new ways to edit images. You can now paint over a photo to change it, mask an area to replace just that part, or gently expand the edges of a picture. New model sources bring more choices, and you can control your images even more precisely by locking in the random seed for the same result every time. It also checks for new models automatically when you open the app.

### Added

- **Paint directly onto a photo** — a new brush tool lets you draw over an image to change or cover parts of it, then send it along with your request.
- **Edit a part of an image** — you can now mask (highlight) a section of a photo so only that area gets redrawn, or expand the edges of a picture to make it larger. This works for models that support it.
- **LoRA support** — LoRA files are small add-ons that teach a model a new style, look, or character. You can pick them from a gallery and apply them per chat session, so you don't have to re-choose them each time.
- **More model sources** — the app now pulls models from CivitAI, a popular site for sharing AI models, in addition to the existing source. This gives you access to a much wider library of models.
- **See model sizes at a glance** — each model now shows how much space it takes up, so you can tell a small file from a large one without guessing.
- **Control the random seed** — each image starts from a random number. You can now pin that number (the "seed") so a good result can be repeated later, or roll a fresh one with a single click.
- **New model types** — support for additional model families such as Flux and Moss has been added, along with a new "edit" mode tuned for changing existing images.
- **Tokenizer support** — some models need an extra helper file to read your words correctly. The app can now download and use these files automatically.
- **Flow-shift setting** — a new quality slider (available on supported models) that helps the model produce cleaner, more detailed images.
- **Automatic update check** — when you open the app, it quietly checks for newer model and runtime settings and gently reminds you when something new is available, so you can keep your options up to date without extra effort.
- **Manage private-model access** — a new section in Settings lets you add, edit, or remove access tokens for private or paid model sources, so you can download models that need a login. Tokens can be given broad or narrow access with simple wildcards.
- **Search tokens** — managing access tokens is easier with a dedicated, searchable list in Settings → Tokens.

### Improved

- **Better model organization** — the model browser was reworked so it can support many different model sites cleanly, and models now show clear, human-readable names instead of long file-style codes.
- **Clearer error messages** — when a generation fails, the app now records the details in the log and shows a simple reminder, instead of dumping confusing technical text into your chat.
- **Cross-platform builds** — the app can now be built for Linux and macOS as well as Windows, bringing it to more computers.
- **New website** — a landing page now showcases the app's features, screenshots, and a video demo, making it easier to learn what it can do.
- **Smoother downloads** — background checks for new settings run quietly at startup without interrupting your work, and failed checks are treated as "nothing new" rather than an error.
- **More models to choose from** — the built-in catalog grew with new providers and model variants, so there are more styles and sizes to pick from.

