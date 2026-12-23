/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

// Pure-math helpers for the resize / crop overlay's single-frame model
// (plans/resize-crop-dual-size.md). The crop box IS the output frame: its
// W/H are the output dimensions, measured in fixed "frame units" —
// container pixels divided by a constant scale captured at ready time —
// so the frame's readout never drifts when the image zooms or pans.
// Every clamp / ratio computation lives here so the component script stays
// focused on Cropper.js wiring. Kept in a standalone module so the math is
// reviewable in isolation — the project has no test runner, but a separate
// unit makes one trivial to add later.

/** Frame (output) dimension floor in frame units. */
export const CROP_MIN = 16

/** Frame (output) dimension cap in frame units. */
export const CROP_MAX = 4096

/**
 * Clamp a frame dimension per-dimension to `[16, 4096]`. Non-finite input
 * falls back to the floor. Used for typed edits, blur healing, presets,
 * preview-handle drags, and the Save / preview pipelines.
 */
export function clampFrameDim(value: number): number {
  if (!Number.isFinite(value)) return CROP_MIN
  return Math.min(CROP_MAX, Math.max(CROP_MIN, Math.round(value)))
}

/**
 * Recompute the counterpart of a locked frame pair from the pair's OWN
 * ratio (NOT the source image's aspect — the frame may already be a
 * cropped / preset size). `prevW` / `prevH` are the pair's values BEFORE
 * the edit — the ratio must come from the pre-edit pair, because deriving
 * it from the new edited value and the unchanged counterpart would be a
 * degenerate no-op. The caller writes the edited dimension verbatim from
 * the raw DOM event and applies only this recomputed counterpart.
 *
 * Returns null (skip the recompute) when the pre-edit pair is non-finite /
 * NaN or either dimension is unusable, so both fields stay exactly as
 * typed and the Save-time validation remains reachable.
 */
export function linkedDim(
  edited: number,
  editedAxis: 'width' | 'height',
  prevW: number,
  prevH: number
): number | null {
  if (!Number.isFinite(edited) || edited <= 0) return null
  if (!Number.isFinite(prevW) || !Number.isFinite(prevH)) return null
  if (prevW <= 0 || prevH <= 0) return null
  const ratio = prevW / prevH
  return clampFrameDim(Math.round(editedAxis === 'width' ? edited / ratio : edited * ratio))
}
