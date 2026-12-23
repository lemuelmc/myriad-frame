# Release Notes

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

