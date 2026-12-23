/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

// Pure-math helpers for the resize / crop overlay's dual-size model
// (plans/resize-crop-dual-size.md). The overlay keeps two independent size
// planes — the crop box (natural px) and the output image ([16, 4096]) — and
// every clamp / ratio computation lives here so the component script stays
// focused on Cropper.js wiring. Kept in a standalone module so the math is
// reviewable in isolation — the project has no test runner, but a separate
// unit makes one trivial to add later.

/** Output dimension bounds — the same range the old resize inputs used. */
export const OUTPUT_MIN = 16
export const OUTPUT_MAX = 4096

/** Crop dimension floor in natural px. */
export const CROP_MIN = 16

/** Relative epsilon for the aspect-mismatch (stretch) warning. */
export const ASPECT_EPSILON = 0.005

/**
 * Natural→container scale factor: `imageData.width / imageData.naturalWidth`.
 * Numeric crop writes multiply natural px by this factor before calling
 * `setCropBoxData()` (mirroring `setData()` in cropperjs methods.js), so
 * they stay correct under rotation and Flip H/V. Returns null when the
 * `getImageData()` result is the `{}` pre-`sized` return or the natural
 * width is unusable.
 */
export function naturalToContainerK(imageData: {
  width?: number
  naturalWidth?: number
}): number | null {
  if (!Number.isFinite(imageData.width) || !Number.isFinite(imageData.naturalWidth)) return null
  if (!imageData.width || !imageData.naturalWidth) return null
  return imageData.width / imageData.naturalWidth
}

/**
 * Clamp a crop dimension to `[min(16, natural), natural]` where `natural` is
 * the axis-correct bound from `getCanvasData().naturalWidth` /
 * `.naturalHeight` (those swap on a 90° rotate, unlike `getImageData()`'s
 * unswapped source axes). The natural bound wins for sub-16 px images so
 * the clamp can never push the box past the image. Non-finite input falls
 * back to the floor.
 */
export function clampCropDim(value: number, natural: number): number {
  if (!Number.isFinite(natural) || natural <= 0) return CROP_MIN
  const floor = Math.min(CROP_MIN, natural)
  if (!Number.isFinite(value)) return floor
  return Math.min(natural, Math.max(floor, Math.round(value)))
}

/** Clamp an output dimension per-dimension to `[16, 4096]`. */
export function clampOutputDim(value: number): number {
  if (!Number.isFinite(value)) return OUTPUT_MIN
  return Math.min(OUTPUT_MAX, Math.max(OUTPUT_MIN, Math.round(value)))
}

/**
 * Recompute the counterpart of a locked output pair from the pair's OWN
 * ratio (NOT the source image's aspect — the output may already be a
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
export function linkedOutputDim(
  edited: number,
  editedAxis: 'width' | 'height',
  prevW: number,
  prevH: number
): number | null {
  if (!Number.isFinite(edited) || edited <= 0) return null
  if (!Number.isFinite(prevW) || !Number.isFinite(prevH)) return null
  if (prevW <= 0 || prevH <= 0) return null
  const ratio = prevW / prevH
  return clampOutputDim(Math.round(editedAxis === 'width' ? edited / ratio : edited * ratio))
}

/**
 * True when the output aspect differs from the crop aspect by more than a
 * relative epsilon (`Math.abs(a - b) > 0.005 * a`). No warning when either
 * crop dimension is still 0 (pre-first-`crop` event) or any value is
 * non-finite / non-positive — the lock state is irrelevant; a locked pair
 * still stretches if the crop box was dragged after the output was set.
 */
export function aspectMismatch(
  outW: number,
  outH: number,
  cropW: number,
  cropH: number
): boolean {
  if (cropW <= 0 || cropH <= 0 || outW <= 0 || outH <= 0) return false
  if (!Number.isFinite(outW) || !Number.isFinite(outH)) return false
  const outRatio = outW / outH
  const cropRatio = cropW / cropH
  return Math.abs(outRatio - cropRatio) > ASPECT_EPSILON * cropRatio
}
