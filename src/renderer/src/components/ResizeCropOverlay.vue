<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Cropper from 'cropperjs'
import 'cropperjs/dist/cropper.css'
import type { ResolutionEntry } from '@shared/types'
import { useAppStore } from '../stores/app'
import { useResizeStore } from '../stores/resize'
import { baseName } from '../search'
import { toast } from '../toast'
import { CROP_MAX, clampFrameDim, linkedDim } from './cropMath'

/**
 * Full-screen non-destructive image resize / crop editor
 * (plans/image-resize-crop.md, frame model in
 * plans/resize-crop-dual-size.md). Driven by the `resize` Pinia store;
 * mounted once in App.vue. The ORIGINAL picked file is never modified —
 * Save produces a NEW PNG under data/tmp/resize/ via `resize:save` and the
 * store records it.
 *
 * Single-frame model — the crop box IS the output frame:
 *  - Frame size: `cropW` / `cropH` are the output dimensions. Drag the box,
 *    type W/H, click a preset, or drag the preview's corner handle — every
 *    control edits the same pair, and the saved PNG is always rendered at
 *    exactly cropW × cropH.
 *  - Image size: the mouse wheel (or the +/− tools) zooms only the subject
 *    image — scroll up makes it larger, scroll down smaller. Zoom never
 *    changes the frame's size or position.
 *  - Image position: middle-click drag pans the image inside the frame.
 * The frame is measured in fixed "frame units" (see `frameK` in the crop
 * section): one frame unit always maps to the same number of container
 * pixels, independent of the current zoom, so `cropW`/`cropH` never drift
 * when the image zooms or pans.
 * One unified save pipeline: `getCroppedCanvas()` at the frame's current
 * position/scale, then a plain `drawImage` onto a cropW × cropH canvas.
 */

const appStore = useAppStore()
const store = useResizeStore()

const imgEl = ref<HTMLImageElement | null>(null)
let cropper: Cropper | null = null
// Set by `onZoomEvent` and consumed by the first `crop` event that follows
// (the render the zoom triggers). That render fires a `crop` event, but
// the frame did not move — only the displayed image scaled. The flag
// tells `onCropEvent` to skip re-syncing the frame plane for that one
// event, so zooming never rewrites the crop W/H (or position) inputs.
// See `onZoomEvent` for why the frame's readout would otherwise drift.
let suppressNextCropSync = false
// Reactive mirror of `cropper !== null` — the cropper instance itself is a
// plain module-scope object (non-reactive), so the Save button's computed
// needs this flag to re-evaluate once the instance is created.
const ready = ref(false)

/** Data URL of the current image (loaded via app:imageFromPath). */
const src = ref('')
/** Natural size of the loaded image (for the header chip / hints). */
const natural = ref({ w: 0, h: 0 })

// ---------- frame plane ----------
// cropW / cropH are the FRAME (output) dimensions, in frame units —
// container pixels divided by the fixed `frameK` captured at ready time.
// They never change on zoom or pan: zoom rescales only the image, pan
// moves only the image. cropX / cropY are the frame's origin in frame
// units too; they are tracked so position-only changes (box face-drag)
// still fire the preview watcher.
const cropW = ref(0)
const cropH = ref(0)
const cropX = ref(0)
const cropY = ref(0)
// Fixed container-px-per-frame-unit scale for this image. Captured once
// in `onCropperReady` from the initial (container-fit) canvas data, so
// the frame's frame-unit readout is stable at every zoom level.
let frameK = 0
// Verbatim display text for the crop W/H inputs, decoupled from the numeric
// cropW/cropH model. The numeric model is clamped ([16, 4096]) and fed to
// setCropBoxData() on every keystroke, so binding `:value` straight to it
// rewrote the input mid-typing (type `1` → clamped to `16` → the `6`
// lands in `166` / the field snaps back). The text refs hold exactly what
// the user typed; only the numeric model / cropper see the clamped value,
// and the text is re-synced from the box on blur or from external `crop`
// events while the input is not focused.
const cropWText = ref('')
const cropHText = ref('')
/** Persistent aspect lock for the frame (free by default). */
const cropLock = ref(false)
const cropLockRatio = ref<number | null>(null)
// Temporary Shift-linking for the frame fields / preview drag, tracked on
// the window (a keyup after focus leaves an input would be missed on the
// input itself). Effective lock = cropLock || shiftHeld.
const shiftHeld = ref(false)
const draggingFrame = ref(false)
// Last known-good frame ratio (w/h), captured whenever both fields are
// finite. A NaN field's old value is overwritten by NaN, so the ratio
// cannot be recovered from the current pair when healing on blur.
const lastCropRatio = ref<number | null>(null)

function trackCropRatio(): void {
  if (Number.isFinite(cropW.value) && Number.isFinite(cropH.value) && cropW.value > 0 && cropH.value > 0) {
    lastCropRatio.value = cropW.value / cropH.value
  }
}

/** Live preview data URL — the frame rendered at cropW × cropH. */
const previewSrc = ref('')
/** Zoom readout: the `zoom` event's ratio (or the ready/Reset seed). */
const zoomPct = ref(0)

const presets = computed<ResolutionEntry[]>(() =>
  store.diffusionType ? appStore.resolutionsFor(store.diffusionType) : []
)
const current = computed(() => store.queue[store.index] ?? null)
const total = computed(() => store.queue.length)
const position = computed(() => store.index + 1)
const multi = computed(() => total.value > 1)
const saveLabel = computed(() => (multi.value ? 'Save & Next' : 'Save'))
const canSave = computed(() => src.value !== '' && ready.value)

// The preset whose dimensions exactly match the current frame pair
// (first match wins) — a computed, never stored, so it cannot drift
// across preset clicks, numeric edits, and handle drags.
const presetName = computed(() => {
  if (!Number.isFinite(cropW.value) || !Number.isFinite(cropH.value)) return ''
  return presets.value.find((p) => p.width === cropW.value && p.height === cropH.value)?.name ?? ''
})

const effectiveCropLock = computed(() => cropLock.value || shiftHeld.value)

// Input refs for the focused-input guard in onCropEvent and the blur
// re-syncs — checked by element identity.
const cropWInput = ref<HTMLInputElement | null>(null)
const cropHInput = ref<HTMLInputElement | null>(null)
const previewImg = ref<HTMLImageElement | null>(null)

/** Resolve when the <img> has decoded its current src (or failed). */
function waitForImage(img: HTMLImageElement): Promise<void> {
  return new Promise((resolve) => {
    if (img.complete && img.naturalWidth > 0) {
      resolve()
      return
    }
    const done = (): void => {
      img.removeEventListener('load', done)
      img.removeEventListener('error', done)
      resolve()
    }
    img.addEventListener('load', done)
    img.addEventListener('error', done)
  })
}

/**
 * Seed the zoom readout from the current canvas data — the container-fit
 * ratio (canvasData.width / naturalWidth), NOT 100%. Used by the `ready`
 * handler and the Reset handler, since `reset()` restores the initial
 * canvas data without dispatching a `zoom` event.
 */
function seedZoomFromCanvas(): void {
  if (!cropper) return
  const canvasData = cropper.getCanvasData()
  if (
    !canvasData ||
    !Number.isFinite(canvasData.width) ||
    !Number.isFinite(canvasData.naturalWidth) ||
    !canvasData.naturalWidth
  )
    return
  zoomPct.value = Math.round((canvasData.width / canvasData.naturalWidth) * 100)
}

/**
 * Sync the frame-plane refs from the cropper's crop box, measured in
 * FRAME units: container px divided by the fixed `frameK` captured at
 * ready time. Because `frameK` never changes with zoom, the frame's
 * W/H (and origin) stay stable at every zoom level — zoom rescales only
 * the image, pan moves only the image, and this re-sync only runs for
 * genuine box changes (see `onCropEvent`). Guarded by the focused-input
 * rule: skip the write while either crop numeric input is focused, so a
 * writeback's own `crop` event cannot clobber a mid-keystroke value.
 */
function syncCropFromData(): void {
  if (!cropper || !frameK) return
  const active = document.activeElement
  if (active === cropWInput.value || active === cropHInput.value) return
  const box = cropper.getCropBoxData()
  if (!box || !Number.isFinite(box.width) || !Number.isFinite(box.height)) return
  cropW.value = Math.round(box.width / frameK)
  cropH.value = Math.round(box.height / frameK)
  cropX.value = Math.round(box.left / frameK)
  cropY.value = Math.round(box.top / frameK)
  cropWText.value = String(cropW.value)
  cropHText.value = String(cropH.value)
}

/** Cropperjs `crop` event handler — re-syncs the frame plane only. */
function onCropEvent(event: Cropper.CropEvent): void {
  void event
  // The first `crop` event after a zoom is the zoom's own render, not a
  // box change (see onZoomEvent) — consume the suppression flag and keep
  // the frame plane exactly as it was. Pans (`move()`) fire `crop`
  // synchronously too: the frame's size is unchanged, only the image
  // moved, so re-syncing is harmless (the frame-unit size reads back
  // identical) and the preview watcher is scheduled via `schedulePreview`.
  if (suppressNextCropSync) {
    suppressNextCropSync = false
    return
  }
  syncCropFromData()
  schedulePreview()
}

function onZoomEvent(event: Cropper.ZoomEvent): void {
  // Cropper.js zooms ONLY the displayed image: `zoomTo()` rescales
  // `canvasData` and leaves the crop box fixed in container pixels. The
  // render that follows fires a `crop` event — the frame itself did not
  // change, so flag it and let `onCropEvent` skip the re-sync for that
  // one event. The frame W/H inputs stay exactly as the user set them;
  // only the zoom readout and the live preview change.
  suppressNextCropSync = true
  zoomPct.value = Math.round(event.detail.ratio * 100)
  schedulePreview()
}

/** Tear down + rebuild the cropper instance for the current queue item. */
watch(
  () => (store.open ? (current.value?.path ?? null) : null),
  async (path) => {
    suppressNextCropSync = false
    cropper?.destroy()
    cropper = null
    ready.value = false
    src.value = ''
    natural.value = { w: 0, h: 0 }
    cropW.value = 0
    cropH.value = 0
    cropX.value = 0
    cropY.value = 0
    frameK = 0
    cropWText.value = ''
    cropHText.value = ''
    cropLock.value = false
    cropLockRatio.value = null
    lastCropRatio.value = null
    previewSrc.value = ''
    shiftHeld.value = false
    draggingFrame.value = false
    if (!path) return
    src.value = await window.api.imageFromPath(path)
    await nextTick()
    if (!imgEl.value || !src.value) return
    await waitForImage(imgEl.value)
    if (!store.open || current.value?.path !== path) return // queue moved on / closed
    natural.value = { w: imgEl.value.naturalWidth, h: imgEl.value.naturalHeight }
    cropper = new Cropper(imgEl.value, {
      viewMode: 1,
      autoCropArea: 1,
      background: false,
      minCropBoxWidth: 8,
      minCropBoxHeight: 8,
      zoomOnWheel: true,
      wheelZoomRatio: 0.1,
      ready: onCropperReady,
      crop: onCropEvent,
      zoom: onZoomEvent
    })
    // `ready.value = true` is set inside onCropperReady — the constructor
    // returns before the async build completes, so seeding from getData()
    // here would read zeros.
  },
  { immediate: true }
)

function onCropperReady(): void {
  if (!cropper) return
  // The box is already cropped at init (autoCrop: true, autoCropArea: 1),
  // so the initial box covers the full canvas. Capture the FIXED
  // container-px-per-frame-unit scale from the initial (container-fit)
  // canvas data: frameK = canvasWidth / naturalWidth, i.e. one frame
  // unit is the initial displayed px of one natural px. Every subsequent
  // frame measurement divides by this constant, so the frame W/H readout
  // is stable at every zoom level. The seed passes through the frame
  // clamp immediately (a 6000 px-wide image seeds cropW = 4096).
  const canvasData = cropper.getCanvasData()
  frameK =
    canvasData && Number.isFinite(canvasData.width) && Number.isFinite(canvasData.naturalWidth) && canvasData.naturalWidth
      ? canvasData.width / canvasData.naturalWidth
      : 0
  cropLock.value = false
  cropLockRatio.value = null
  previewSrc.value = ''
  shiftHeld.value = false
  draggingFrame.value = false
  lastCropRatio.value = null
  syncCropFromData()
  if (Number.isFinite(cropW.value) && cropW.value > CROP_MAX) cropW.value = CROP_MAX
  if (Number.isFinite(cropH.value) && cropH.value > CROP_MAX) cropH.value = CROP_MAX
  if (cropW.value > 0 && cropH.value > 0) {
    if (cropLock.value) cropper.setAspectRatio(cropW.value / cropH.value)
    applyFrameSize(cropW.value, cropH.value)
  }
  cropWText.value = String(cropW.value)
  cropHText.value = String(cropH.value)
  trackCropRatio()
  seedZoomFromCanvas()
  ready.value = true
  schedulePreview()
}

// ---------- crop plane wiring ----------

/**
 * Push a frame-unit size into the cropper's box. `frameK` is the fixed
 * container-px-per-frame-unit scale (captured at ready time), so the
 * written container px never depend on the current zoom. When the frame
 * is locked, only the edited axis is passed — the library re-derives the
 * other from `options.aspectRatio`.
 */
function applyFrameSize(width?: number, height?: number): void {
  if (!cropper || !frameK) return
  const data: { width?: number; height?: number } = {}
  if (Number.isFinite(width)) data.width = (width as number) * frameK
  if (Number.isFinite(height)) data.height = (height as number) * frameK
  if (!data.width && !data.height) return
  cropper.setCropBoxData(data)
}

/**
 * Raw DOM-event handlers for the frame fields. The edited field is
 * written verbatim (NaN stays NaN for empty / non-numeric input — never
 * coerced to 0, so the Save-time validation stays reachable); when the
 * effective lock is on, the counterpart is recomputed from the pre-edit
 * pair's own ratio and clamped. A NaN pre-edit pair skips the recompute.
 * The box is written through `applyFrameSize` so the frame moves with
 * the typed value at any zoom level.
 */
function onCropWidthInput(e: Event): void {
  const input = e.target as HTMLInputElement
  // Keep the edited field exactly as typed (even a half-typed `1` of `16`,
  // or an emptied field) — the numeric model below may hold NaN, and a
  // `:value` binding to it would rewrite the DOM value mid-keystroke.
  cropWText.value = input.value
  const prevW = cropW.value
  const prevH = cropH.value
  const raw = parseInt(input.value, 10)
  cropW.value = Number.isNaN(raw) ? NaN : raw
  if (effectiveCropLock.value && Number.isFinite(cropW.value)) {
    const next = linkedDim(cropW.value, 'width', prevW, prevH)
    if (next !== null) {
      cropH.value = next
      cropHText.value = String(next)
    }
  }
  applyFrameSize(Number.isFinite(cropW.value) ? cropW.value : undefined)
  trackCropRatio()
}

function onCropHeightInput(e: Event): void {
  const input = e.target as HTMLInputElement
  // Keep the edited field exactly as typed — see onCropWidthInput.
  cropHText.value = input.value
  const prevW = cropW.value
  const prevH = cropH.value
  const raw = parseInt(input.value, 10)
  cropH.value = Number.isNaN(raw) ? NaN : raw
  if (effectiveCropLock.value && Number.isFinite(cropH.value)) {
    const next = linkedDim(cropH.value, 'height', prevW, prevH)
    if (next !== null) {
      cropW.value = next
      cropWText.value = String(next)
    }
  }
  applyFrameSize(undefined, Number.isFinite(cropH.value) ? cropH.value : undefined)
  trackCropRatio()
}

/**
 * Blur healing: a finite out-of-range value is clamped into [16, 4096]
 * and written to the box; a NaN field is healed from the untouched
 * counterpart only when the lock is on (and the counterpart is usable).
 * With the lock off (or both fields NaN) the NaN is deliberately left
 * in place — that is what keeps the Save-time "Enter a valid width and
 * height" toast reachable for an emptied field.
 */
function onCropInputBlur(axis: 'width' | 'height'): void {
  if (axis === 'width') {
    if (Number.isFinite(cropW.value)) {
      cropW.value = clampFrameDim(cropW.value)
      applyFrameSize(cropW.value)
    } else if (cropLock.value && Number.isFinite(cropH.value) && cropH.value > 0 && lastCropRatio.value !== null) {
      cropW.value = clampFrameDim(Math.round(cropH.value * lastCropRatio.value))
      applyFrameSize(cropW.value)
    }
  } else {
    if (Number.isFinite(cropH.value)) {
      cropH.value = clampFrameDim(cropH.value)
      applyFrameSize(undefined, cropH.value)
    } else if (cropLock.value && Number.isFinite(cropW.value) && cropW.value > 0 && lastCropRatio.value !== null) {
      cropH.value = clampFrameDim(Math.round(cropW.value / lastCropRatio.value))
      applyFrameSize(undefined, cropH.value)
    }
  }
  syncCropTexts()
  trackCropRatio()
  clearShiftHeld()
}

/** Re-sync both crop display texts from the numeric model (NaN → ''). */
function syncCropTexts(): void {
  cropWText.value = Number.isFinite(cropW.value) ? String(cropW.value) : ''
  cropHText.value = Number.isFinite(cropH.value) ? String(cropH.value) : ''
}

function toggleCropLock(): void {
  if (!cropper || cropW.value === 0 || cropH.value === 0) return
  // Capture the current box in container coordinates BEFORE setAspectRatio()
  // — it re-anchors (and re-centers) the box, so re-applying only the size
  // would silently move it. The capture and the re-apply use the same
  // coordinate space, so no `frameK` conversion is needed.
  const box = cropper.getCropBoxData()
  if (!box || !box.width || !box.height) return
  const turningOn = !cropLock.value
  cropLock.value = turningOn
  cropLockRatio.value = turningOn ? cropW.value / cropH.value : null
  cropper.setAspectRatio(turningOn ? cropLockRatio.value as number : NaN)
  cropper.setCropBoxData({ left: box.left, top: box.top, width: box.width, height: box.height })
}

/** Presets set the frame size directly (clamped to [16, 4096]). */
function pickPreset(p: ResolutionEntry): void {
  cropW.value = clampFrameDim(p.width)
  cropH.value = clampFrameDim(p.height)
  syncCropTexts()
  trackCropRatio()
  // Locked: re-point the library's aspect ratio at the preset pair
  // first, so its widthChanged re-derivation lands on the preset height.
  if (cropLock.value) {
    cropLockRatio.value = cropW.value / cropH.value
    cropper?.setAspectRatio(cropLockRatio.value)
  }
  applyFrameSize(cropW.value, cropH.value)
}

/** Window-level Shift tracker — keyup after focus leaves an input must not be missed. */
function onWindowKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Shift') shiftHeld.value = true
}

function onWindowKeyUp(e: KeyboardEvent): void {
  if (e.key === 'Shift') shiftHeld.value = false
}

function clearShiftHeld(): void {
  shiftHeld.value = false
}

// ---------- tools ----------

function zoom(delta: number): void {
  cropper?.zoom(delta)
}

function rotate(deg: number): void {
  cropper?.rotate(deg)
}

function flip(axis: 'x' | 'y'): void {
  if (!cropper) return
  const imageData = cropper.getImageData()
  if (!imageData || !Number.isFinite(imageData.scaleX) || !Number.isFinite(imageData.scaleY)) {
    // Pre-`sized` `{}` return — fall back to 1 so the first flip lands at -1.
    if (axis === 'x') cropper.scaleX(-1)
    else cropper.scaleY(-1)
    return
  }
  if (axis === 'x') cropper.scaleX(-(imageData.scaleX || 1))
  else cropper.scaleY(-(imageData.scaleY || 1))
}

function resetCrop(): void {
  if (!cropper) return
  cropper.reset()
  // reset() dispatches no `zoom` event — re-seed the readout itself.
  seedZoomFromCanvas()
  // reset() restores the free-ratio initial box; re-assert the stored
  // lock ratio so the box re-anchors predictably at the locked ratio.
  // (Its own `crop` event re-syncs the crop plane.)
  if (cropLock.value && cropLockRatio.value !== null) {
    cropper.setAspectRatio(cropLockRatio.value)
  }
}

function fullImage(): void {
  if (!cropper) return
  const canvasData = cropper.getCanvasData()
  if (!canvasData || !canvasData.width || !canvasData.height) return
  if (cropLock.value) {
    // Pass left/top + width only — the library re-derives the height from
    // the locked ratio and clamps it to the canvas (fills the width only
    // when the locked ratio differs from the canvas ratio).
    cropper.setCropBoxData({ left: 0, top: 0, width: canvasData.width })
  } else {
    cropper.setCropBoxData({
      left: 0,
      top: 0,
      width: canvasData.width,
      height: canvasData.height
    })
  }
}

// ---------- middle-click panning ----------
// Middle-drag repositions the image (cropperjs `move()`) WITHOUT touching the
// left-drag crop behavior. The `.middle.prevent` template modifier keeps the
// browser's middle-click autoscroll out of the way.
const panning = ref(false)
let panLast = { x: 0, y: 0 }

function startPan(e: MouseEvent): void {
  if (!cropper) return
  panLast = { x: e.clientX, y: e.clientY }
  panning.value = true
  window.addEventListener('mousemove', onPanMove)
  window.addEventListener('mouseup', endPan)
}

function onPanMove(e: MouseEvent): void {
  if (!panning.value || !cropper) return
  cropper.move(e.clientX - panLast.x, e.clientY - panLast.y)
  panLast = { x: e.clientX, y: e.clientY }
}

function endPan(): void {
  panning.value = false
  window.removeEventListener('mousemove', onPanMove)
  window.removeEventListener('mouseup', endPan)
}

// ---------- frame output pipeline ----------

/**
 * Render the frame's current content at exactly cropW × cropH:
 * `getCroppedCanvas()` at the frame's current position/scale, then (only
 * when the returned canvas differs from the frame size) a plain
 * `drawImage` onto a fresh cropW × cropH canvas. Compares against the
 * returned canvas, not the rounded cropW/cropH state.
 */
function buildFrameCanvas(): HTMLCanvasElement | null {
  if (!cropper) return null
  const w = clampFrameDim(cropW.value)
  const h = clampFrameDim(cropH.value)
  const cropCanvas = cropper.getCroppedCanvas({ imageSmoothingQuality: 'high' })
  if (!cropCanvas) return null
  if (cropCanvas.width === w && cropCanvas.height === h) return cropCanvas
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(cropCanvas, 0, 0, w, h)
  return canvas
}

/** Produce the processed PNG for the current image and persist it. */
async function saveCurrent(): Promise<string | null> {
  if (!src.value) return null
  // Non-finite (NaN, e.g. an empty field — the frame handlers keep NaN
  // rather than coercing to 0) or <= 0 → toast and abort. Finite
  // out-of-range values (> 4096) are silently clamped, matching the old
  // saveCurrent() behavior.
  if (!Number.isFinite(cropW.value) || !Number.isFinite(cropH.value) || cropW.value <= 0 || cropH.value <= 0) {
    toast('Enter a valid width and height', 'error')
    return null
  }
  const canvas = buildFrameCanvas()
  if (!canvas) {
    toast('Processing failed — adjust and try again', 'error')
    return null
  }
  try {
    const res = await window.api.resizeSave({ png: canvas.toDataURL('image/png') })
    return res.path
  } catch (e) {
    toast(e instanceof Error ? e.message : 'Failed to save the resized image', 'error')
    return null
  }
}

/** Save the current image and advance the queue (the store handles advancing). */
async function save(): Promise<void> {
  const path = await saveCurrent()
  if (path) store.commitCurrent(path)
}

/** Pass the current image through unmodified and advance the queue. */
function skip(): void {
  store.skipCurrent()
}

/** Abort the whole add — nothing is attached. */
function cancel(): void {
  store.cancelAll()
}

// ---------- debounced live preview ----------
// The preview is the frame rendered at cropW × cropH, so it refreshes on
// every frame change AND on every zoom / pan (the frame's content
// changes even though its size does not). `onCropEvent` and
// `onZoomEvent` schedule it directly; the watcher covers numeric edits
// and handle drags. During a handle drag the watcher returns early and
// the preview box tracks the live cropW/cropH via CSS `aspect-ratio`
// instead of re-rendering per frame.
let previewTimer: ReturnType<typeof setTimeout> | null = null

function regeneratePreview(): void {
  if (draggingFrame.value) return
  if (!cropper || !ready.value) return
  const canvas = buildFrameCanvas()
  previewSrc.value = canvas ? canvas.toDataURL('image/png') : ''
}

function schedulePreview(): void {
  if (draggingFrame.value) return
  if (previewTimer) clearTimeout(previewTimer)
  previewTimer = setTimeout(regeneratePreview, 200)
}

watch(
  [cropW, cropH, cropX, cropY],
  () => {
    schedulePreview()
  },
  { immediate: false }
)

// ---------- preview corner-handle drag ----------
// Resizes the FRAME by dragging the preview's bottom-right handle. The
// display scale (displayedWidth / cropW) is read ONCE at drag start, so
// the mapping is a constant px-per-px rate even when a width/height cap
// makes the live scale drift. Linked (cropLock || Shift) → horizontal
// delta drives cropW and cropH follows from the start-of-drag ratio;
// unlinked → only cropW changes.
let dragStart: { x: number; scale: number; cropW: number; cropH: number } | null = null

function onPreviewHandleDown(e: PointerEvent): void {
  if (!previewImg.value || !Number.isFinite(cropW.value) || !Number.isFinite(cropH.value)) return
  const rect = previewImg.value.getBoundingClientRect()
  if (!rect.width) return
  dragStart = { x: e.clientX, scale: rect.width / cropW.value, cropW: cropW.value, cropH: cropH.value }
  draggingFrame.value = true
  ;(e.target as Element).setPointerCapture(e.pointerId)
  e.preventDefault()
}

function onPreviewHandleMove(e: PointerEvent): void {
  if (!dragStart || !draggingFrame.value) return
  const deltaPx = e.clientX - dragStart.x
  const newW = clampFrameDim(Math.round(dragStart.cropW + deltaPx / dragStart.scale))
  cropW.value = newW
  cropWText.value = String(newW)
  if (cropLock.value || e.shiftKey) {
    const linked = linkedDim(newW, 'width', dragStart.cropW, dragStart.cropH)
    if (linked !== null) {
      cropH.value = linked
      cropHText.value = String(linked)
    }
  }
  if (Number.isFinite(cropW.value) && Number.isFinite(cropH.value)) {
    applyFrameSize(cropW.value, cropH.value)
  }
  trackCropRatio()
}

function endPreviewHandleDrag(e: PointerEvent): void {
  if (!dragStart) return
  dragStart = null
  draggingFrame.value = false
  try {
    ;(e.target as Element).releasePointerCapture(e.pointerId)
  } catch {
    // Capture may already be released; the flag clearing is what matters.
  }
  regeneratePreview()
}

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer)
  suppressNextCropSync = false
  cropper?.destroy()
  cropper = null
  ready.value = false
  window.removeEventListener('mousemove', onPanMove)
  window.removeEventListener('mouseup', endPan)
  window.removeEventListener('keydown', onWindowKeyDown)
  window.removeEventListener('keyup', onWindowKeyUp)
})

if (typeof window !== 'undefined') {
  // Window-level Shift tracker — registered on mount, removed above.
  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener('keyup', onWindowKeyUp)
}
</script>

<template>
  <div v-if="store.open" class="rz-overlay">
    <div class="rz-head">
      <span class="rz-title">Resize / Crop</span>
      <span class="rz-file" :title="current?.path">{{ baseName(current?.path ?? '') }}</span>
      <span v-if="multi" class="rz-pos">{{ position }} / {{ total }}</span>
      <span class="rz-hint">The original file is never modified — edits are saved as a copy</span>
    </div>
    <div class="rz-body">
      <div class="rz-canvas" :class="{ panning }" @mousedown.middle.prevent="startPan($event)">
        <img v-if="src" ref="imgEl" :src="src" alt="" class="rz-img" />
        <div v-else class="rz-error">Could not load this image — use Skip to add it as-is.</div>
      </div>
      <div class="rz-side">
        <!-- Frame (output) size -->
        <div class="rz-section">Crop size</div>
        <div class="rz-dims">
          <label class="rz-field">
            <span>Width</span>
            <input
              ref="cropWInput"
              :value="cropWText"
              type="number"
              :min="16"
              :max="CROP_MAX"
              @input="onCropWidthInput($event)"
              @blur="onCropInputBlur('width')"
            />
          </label>
          <label class="rz-field">
            <span>Height</span>
            <input
              ref="cropHInput"
              :value="cropHText"
              type="number"
              :min="16"
              :max="CROP_MAX"
              @input="onCropHeightInput($event)"
              @blur="onCropInputBlur('height')"
            />
          </label>
        </div>
        <label class="rz-lock">
          <input :checked="cropLock" type="checkbox" @change="toggleCropLock()" />
          <span>Lock crop aspect ratio</span>
        </label>
        <div class="rz-hint-text">Drag the box to resize. Hold Shift while dragging to lock the ratio for that drag.</div>

        <div v-if="previewSrc" class="rz-preview-wrap">
          <div class="rz-preview">
            <img
              ref="previewImg"
              :src="previewSrc"
              alt="Preview"
              :style="draggingFrame ? { aspectRatio: `${cropW} / ${cropH}` } : undefined"
            />
            <div
              class="rz-handle"
              title="Drag to resize frame"
              @pointerdown="onPreviewHandleDown($event)"
              @pointermove="onPreviewHandleMove($event)"
              @pointerup="endPreviewHandleDrag($event)"
              @pointercancel="endPreviewHandleDrag($event)"
            ></div>
          </div>
        </div>

        <template v-if="presets.length">
          <div class="rz-section">Presets — {{ store.diffusionType }}</div>
          <div class="rz-presets">
            <button
              v-for="p in presets"
              :key="p.name"
              class="rz-preset"
              :class="{ active: presetName === p.name }"
              type="button"
              @click="pickPreset(p)"
            >
              <span class="rz-preset-name">{{ p.name }}</span>
              <span class="rz-preset-dims">{{ p.width }}×{{ p.height }}</span>
            </button>
          </div>
        </template>
        <div v-else class="rz-empty">No resolution presets for this model.</div>

        <!-- Tools -->
        <div class="rz-section">Tools</div>
        <div class="rz-tools">
          <button type="button" title="Zoom in" @click="zoom(0.1)">+</button>
          <button type="button" title="Zoom out" @click="zoom(-0.1)">−</button>
          <button type="button" title="Rotate left" @click="rotate(-90)">↺</button>
          <button type="button" title="Rotate right" @click="rotate(90)">↻</button>
          <button type="button" title="Flip horizontally" @click="flip('x')">⇋</button>
          <button type="button" title="Flip vertically" @click="flip('y')">⇅</button>
          <button type="button" title="Full image" @click="fullImage()">Full image</button>
          <button type="button" title="Reset crop" @click="resetCrop()">Reset</button>
        </div>
        <div class="rz-hint-text">Zoom: {{ zoomPct }}% · Scroll over the image to zoom the image in or out</div>
        <div class="rz-hint-text">Middle-drag to move the image inside the frame</div>
        <div v-if="natural.w" class="rz-hint-text">Source: {{ natural.w }}×{{ natural.h }}</div>
      </div>
    </div>
    <div class="rz-foot">
      <button class="rz-btn" type="button" @click="cancel()">Cancel</button>
      <span class="rz-spacer"></span>
      <button class="rz-btn" type="button" @click="skip()">
        Skip{{ multi ? ' (add as-is)' : '' }}
      </button>
      <button class="rz-btn primary" type="button" :disabled="!canSave" @click="save()">
        {{ saveLabel }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.rz-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}
.rz-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
}
.rz-title {
  font-weight: 600;
  color: var(--text);
}
.rz-file {
  color: var(--text-dim);
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rz-pos {
  color: var(--accent);
  font-weight: 600;
}
.rz-hint {
  margin-left: auto;
  color: var(--text-faint);
  font-size: 12px;
}
.rz-body {
  flex: 1;
  display: flex;
  min-height: 0;
}
.rz-canvas {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
}
.rz-canvas.panning {
  cursor: grabbing;
}
.rz-img {
  display: block;
  max-width: 100%;
}
.rz-error {
  color: var(--danger);
  padding: 24px;
}
.rz-side {
  width: 300px;
  flex-shrink: 0;
  overflow-y: auto;
  padding: 14px;
  border-left: 1px solid var(--border);
  background: var(--bg-panel);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rz-section {
  color: var(--text-faint);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  margin-top: 4px;
}
.rz-dims {
  display: flex;
  gap: 8px;
}
.rz-field {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--text-dim);
  font-size: 12px;
}
.rz-field input {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  padding: 6px 8px;
}
.rz-presets {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rz-preset {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-dim);
  cursor: pointer;
  text-align: left;
}
.rz-preset.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.rz-preset.active .rz-preset-name {
  color: var(--text);
}
.rz-preset-name {
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rz-preset-dims {
  color: var(--text-faint);
  font-size: 12px;
  flex-shrink: 0;
}
.rz-empty {
  color: var(--text-faint);
  font-size: 12px;
}
.rz-tools {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.rz-tools button {
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-dim);
  cursor: pointer;
}
.rz-tools button:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.rz-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  background: var(--bg-panel);
}
.rz-spacer {
  flex: 1;
}
.rz-btn {
  padding: 8px 16px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--text-dim);
  cursor: pointer;
}
.rz-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.rz-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.rz-btn.primary:hover {
  background: var(--accent-hover);
}
.rz-btn.primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.rz-lock {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-dim);
  font-size: 12px;
  cursor: pointer;
}
.rz-lock input {
  accent-color: var(--accent);
}
.rz-hint-text {
  color: var(--text-faint);
  font-size: 12px;
}
.rz-actions {
  display: flex;
  gap: 8px;
}
.rz-warn {
  color: var(--danger);
  font-size: 12px;
}
.rz-preview-wrap {
  position: relative;
}
.rz-preview {
  position: relative;
  display: flex;
  justify-content: center;
  padding: 8px 0;
}
.rz-preview img {
  max-height: 120px;
  max-width: 100%;
  border: 1px solid var(--border);
  border-radius: 4px;
}
.rz-handle {
  position: absolute;
  right: 4px;
  bottom: 4px;
  width: 12px;
  height: 12px;
  background: var(--accent);
  border: 1px solid var(--bg);
  border-radius: 2px;
  cursor: nwse-resize;
  touch-action: none;
}
</style>
