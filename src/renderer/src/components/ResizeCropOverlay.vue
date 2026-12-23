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
import {
  OUTPUT_MIN,
  OUTPUT_MAX,
  aspectMismatch,
  clampCropDim,
  clampOutputDim,
  linkedOutputDim,
  naturalToContainerK
} from './cropMath'

/**
 * Full-screen non-destructive image resize / crop editor
 * (plans/image-resize-crop.md, dual-size rework in
 * plans/resize-crop-dual-size.md). Driven by the `resize` Pinia store;
 * mounted once in App.vue. The ORIGINAL picked file is never modified —
 * Save produces a NEW PNG under data/tmp/resize/ via `resize:save` and the
 * store records it.
 *
 * Two independent size planes:
 *  - Crop plane: the crop box (natural px), dragged by hand, Shift-drag to
 *    lock the aspect for one drag, or a persistent lock toggle. Output
 *    size never moves the box.
 *  - Output plane: the size of the saved PNG, set by presets, custom W/H,
 *    a lock toggle, or dragging the preview's corner handle. Dragging the
 *    crop box never changes the output size.
 * One unified save pipeline: native-resolution `getCroppedCanvas()`, then
 * a plain `drawImage` onto an outW×outH canvas when the sizes differ.
 */

const appStore = useAppStore()
const store = useResizeStore()

const imgEl = ref<HTMLImageElement | null>(null)
let cropper: Cropper | null = null
// Reactive mirror of `cropper !== null` — the cropper instance itself is a
// plain module-scope object (non-reactive), so the Save button's computed
// needs this flag to re-evaluate once the instance is created.
const ready = ref(false)

/** Data URL of the current image (loaded via app:imageFromPath). */
const src = ref('')
/** Natural size of the loaded image (for the header chip / hints). */
const natural = ref({ w: 0, h: 0 })

// ---------- crop plane ----------
// Natural-image coordinates from `getData(true)` on every `crop` event.
// cropX/cropY exist so position-only changes (pan, face-dragging the box)
// fire the preview watcher even though the dimensions don't change.
const cropW = ref(0)
const cropH = ref(0)
const cropX = ref(0)
const cropY = ref(0)
// Verbatim display text for the crop W/H inputs, decoupled from the numeric
// cropW/cropH model. The numeric model is clamped ([16, natural]) and fed
// to setCropBoxData() on every keystroke, so binding `:value` straight to
// it rewrote the input mid-typing (type `1` → clamped to `16` → the `6`
// lands in `166` / the field snaps back). The text refs hold exactly what
// the user typed; only the numeric model / cropper see the clamped value,
// and the text is re-synced from the box on blur or from external `crop`
// events while the input is not focused.
const cropWText = ref('')
const cropHText = ref('')
// Persistent aspect lock for the crop box. The ratio is STORED when the
// lock is switched on (Reset restores the free-ratio initial box, so the
// ratio cannot be recomputed from cropW/cropH at re-assertion time).
const cropLock = ref(false)
const cropLockRatio = ref<number | null>(null)

// ---------- output plane ----------
const outW = ref(0)
const outH = ref(0)
// Verbatim display text for the output W/H inputs, decoupled from the
// numeric outW/outH model — the same fight as the crop inputs: the edited
// field is written verbatim, but a linked counterpart recompute, a preset
// click, or a preview drag would rewrite a `:value="outW"` binding
// mid-typing (and `:value` with a NaN model renders inconsistently). Only
// the counterpart's text is re-synced on edit; both are re-synced on
// external changes (preset / Use crop size / preview drag / blur).
const outWText = ref('')
const outHText = ref('')

/** Re-sync both output display texts from the numeric model (NaN → ''). */
function syncOutTexts(): void {
  outWText.value = Number.isFinite(outW.value) ? String(outW.value) : ''
  outHText.value = Number.isFinite(outH.value) ? String(outH.value) : ''
}
const outLock = ref(true)
// Temporary Shift-linking for the output fields / preview drag, tracked
// on the window (a keyup after focus leaves an input would be missed on
// the input itself). Effective lock = outLock || shiftHeld.
const shiftHeld = ref(false)
const draggingOutput = ref(false)
// Last known-good output ratio (w/h), captured whenever both fields are
// finite. A NaN field's old value is overwritten by NaN, so the ratio
// cannot be recovered from the current pair when healing on blur.
const lastOutRatio = ref<number | null>(null)

function trackOutRatio(): void {
  if (
    Number.isFinite(outW.value) &&
    Number.isFinite(outH.value) &&
    outW.value > 0 &&
    outH.value > 0
  ) {
    lastOutRatio.value = outW.value / outH.value
  }
}

/** Live preview data URL — the two-step pipeline rendered at outW×outH. */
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

// The preset whose dimensions exactly match the current output pair
// (first match wins) — a computed, never stored, so it cannot drift
// across preset clicks, numeric edits, and handle drags.
const presetName = computed(() => {
  if (!Number.isFinite(outW.value) || !Number.isFinite(outH.value)) return ''
  return presets.value.find((p) => p.width === outW.value && p.height === outH.value)?.name ?? ''
})

const effectiveOutLock = computed(() => outLock.value || shiftHeld.value)
const stretchWarning = computed(() =>
  aspectMismatch(outW.value, outH.value, cropW.value, cropH.value)
)

// Input refs for the focused-input guard in onCropEvent and the blur
// re-syncs — checked by element identity.
const cropWInput = ref<HTMLInputElement | null>(null)
const cropHInput = ref<HTMLInputElement | null>(null)
const outWInput = ref<HTMLInputElement | null>(null)
const outHInput = ref<HTMLInputElement | null>(null)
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
 * Sync the crop-plane refs from the cropper's natural-coordinate crop
 * box. Guarded by the focused-input rule: skip the write while either
 * crop numeric input is focused, so a writeback's own `crop` event
 * cannot clobber a mid-keystroke value.
 */
function syncCropFromData(): void {
  if (!cropper) return
  const active = document.activeElement
  if (active === cropWInput.value || active === cropHInput.value) return
  const data = cropper.getData(true)
  cropW.value = Math.round(data.width)
  cropH.value = Math.round(data.height)
  cropX.value = Math.round(data.x)
  cropY.value = Math.round(data.y)
  cropWText.value = String(cropW.value)
  cropHText.value = String(cropH.value)
}

/** Cropperjs `crop` event handler — re-syncs the crop plane only. */
function onCropEvent(event: Cropper.CropEvent): void {
  void event
  syncCropFromData()
}

function onZoomEvent(event: Cropper.ZoomEvent): void {
  zoomPct.value = Math.round(event.detail.ratio * 100)
}

/** Tear down + rebuild the cropper instance for the current queue item. */
watch(
  () => (store.open ? (current.value?.path ?? null) : null),
  async (path) => {
    cropper?.destroy()
    cropper = null
    ready.value = false
    src.value = ''
    natural.value = { w: 0, h: 0 }
    cropW.value = 0
    cropH.value = 0
    cropX.value = 0
    cropY.value = 0
    outW.value = 0
    outH.value = 0
    cropWText.value = ''
    cropHText.value = ''
    outWText.value = ''
    outHText.value = ''
    cropLock.value = false
    cropLockRatio.value = null
    outLock.value = true
    lastOutRatio.value = null
    previewSrc.value = ''
    shiftHeld.value = false
    draggingOutput.value = false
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
  // so the initial box covers the full canvas. Seed both planes from it —
  // the outW/outH seed is one-time: subsequent `crop` events update only
  // the crop plane. The seed passes through the output clamp immediately
  // (a 6000 px-wide image seeds outW = 4096, not 6000).
  cropLock.value = false
  cropLockRatio.value = null
  outLock.value = true
  previewSrc.value = ''
  shiftHeld.value = false
  draggingOutput.value = false
  syncCropFromData()
  outW.value = clampOutputDim(cropW.value)
  outH.value = clampOutputDim(cropH.value)
  syncOutTexts()
  trackOutRatio()
  seedZoomFromCanvas()
  ready.value = true
}

// ---------- crop plane wiring ----------

/** Natural bounds for crop clamps — `getCanvasData()` swaps axes on a 90° rotate. */
function cropNaturalBounds(): { w: number; h: number } | null {
  if (!cropper) return null
  const canvasData = cropper.getCanvasData()
  if (
    !canvasData ||
    !Number.isFinite(canvasData.naturalWidth) ||
    !Number.isFinite(canvasData.naturalHeight)
  )
    return null
  if (!canvasData.naturalWidth || !canvasData.naturalHeight) return null
  return { w: canvasData.naturalWidth, h: canvasData.naturalHeight }
}

/** Apply a typed crop width to the box (locked: width only, height re-derived). */
function onCropWidthInput(e: Event): void {
  const input = e.target as HTMLInputElement
  // Keep the field exactly as typed — the numeric model is clamped below,
  // and binding the input to it would rewrite the DOM value mid-keystroke
  // (typing `1` clamps to `16`, so the next keystroke lands in `166`).
  cropWText.value = input.value
  const raw = parseInt(input.value, 10)
  if (!cropper || cropW.value === 0) return
  const bounds = cropNaturalBounds()
  if (!bounds) return
  const k = naturalToContainerK(cropper.getImageData())
  if (k === null) return
  const next = clampCropDim(Number.isNaN(raw) ? cropW.value : raw, bounds.w)
  cropW.value = next
  cropper.setCropBoxData({ width: next * k })
  // Locked: the library re-derives the height — mirror it into the
  // counterpart text so it doesn't go stale until blur.
  if (cropLock.value) {
    const data = cropper.getData(true)
    cropH.value = Math.round(data.height)
    cropHText.value = String(cropH.value)
  }
}

/** Apply a typed crop height to the box (locked: height only, width re-derived). */
function onCropHeightInput(e: Event): void {
  const input = e.target as HTMLInputElement
  // Keep the field exactly as typed — see onCropWidthInput.
  cropHText.value = input.value
  const raw = parseInt(input.value, 10)
  if (!cropper || cropH.value === 0) return
  const bounds = cropNaturalBounds()
  if (!bounds) return
  const k = naturalToContainerK(cropper.getImageData())
  if (k === null) return
  const next = clampCropDim(Number.isNaN(raw) ? cropH.value : raw, bounds.h)
  cropH.value = next
  cropper.setCropBoxData({ height: next * k })
  // Locked: the library re-derives the width — mirror it into the
  // counterpart text so it doesn't go stale until blur.
  if (cropLock.value) {
    const data = cropper.getData(true)
    cropW.value = Math.round(data.width)
    cropWText.value = String(cropW.value)
  }
}

/** On blur, re-sync both crop inputs from the box (the library clamps oversized writes). */
function onCropInputBlur(): void {
  syncCropFromData()
  clearShiftHeld()
}

function toggleCropLock(): void {
  if (!cropper || cropW.value === 0 || cropH.value === 0) return
  // Capture the current box in container coordinates BEFORE setAspectRatio()
  // — it re-anchors (and re-centers) the box, so re-applying only the size
  // would silently move it. The capture and the re-apply use the same
  // coordinate space, so no `k` conversion is needed.
  const box = cropper.getCropBoxData()
  if (!box || !box.width || !box.height) return
  const turningOn = !cropLock.value
  cropLock.value = turningOn
  cropLockRatio.value = turningOn ? cropW.value / cropH.value : null
  cropper.setAspectRatio(turningOn ? cropLockRatio.value as number : NaN)
  cropper.setCropBoxData({ left: box.left, top: box.top, width: box.width, height: box.height })
}

// ---------- output plane wiring ----------

function pickPreset(p: ResolutionEntry): void {
  outW.value = p.width
  outH.value = p.height
  syncOutTexts()
  trackOutRatio()
}

function useCropSize(): void {
  outW.value = clampOutputDim(cropW.value)
  outH.value = clampOutputDim(cropH.value)
  syncOutTexts()
  trackOutRatio()
}

/**
 * Raw DOM-event handlers for the output fields. The edited field is
 * written verbatim (NaN stays NaN for empty / non-numeric input — never
 * coerced to 0, so the Save-time validation stays reachable); when the
 * effective lock is on, the counterpart is recomputed from the pre-edit
 * pair's own ratio and clamped. A NaN pre-edit pair skips the recompute.
 */
function onOutWidthInput(e: Event): void {
  const input = e.target as HTMLInputElement
  // Keep the edited field exactly as typed (even a half-typed `1` of `16`,
  // or an emptied field) — the numeric model below may hold NaN, and a
  // `:value` binding to it would rewrite the DOM value mid-keystroke.
  outWText.value = input.value
  const prevW = outW.value
  const prevH = outH.value
  const raw = parseInt(input.value, 10)
  outW.value = Number.isNaN(raw) ? NaN : raw
  if (effectiveOutLock.value && Number.isFinite(outW.value)) {
    const next = linkedOutputDim(outW.value, 'width', prevW, prevH)
    if (next !== null) {
      outH.value = next
      outHText.value = String(next)
    }
  }
  trackOutRatio()
}

function onOutHeightInput(e: Event): void {
  const input = e.target as HTMLInputElement
  // Keep the edited field exactly as typed — see onOutWidthInput.
  outHText.value = input.value
  const prevW = outW.value
  const prevH = outH.value
  const raw = parseInt(input.value, 10)
  outH.value = Number.isNaN(raw) ? NaN : raw
  if (effectiveOutLock.value && Number.isFinite(outH.value)) {
    const next = linkedOutputDim(outH.value, 'height', prevW, prevH)
    if (next !== null) {
      outW.value = next
      outWText.value = String(next)
    }
  }
  trackOutRatio()
}

/**
 * Blur healing: a finite out-of-range value is clamped into [16, 4096];
 * a NaN field is healed from the untouched counterpart only when the
 * effective lock is on (and the counterpart is usable). With the lock
 * off (or both fields NaN) the NaN is deliberately left in place — that
 * is what keeps the Save-time "Enter a valid width and height" toast
 * reachable for an emptied field.
 */
function onOutInputBlur(axis: 'width' | 'height'): void {
  if (axis === 'width') {
    if (Number.isFinite(outW.value)) outW.value = clampOutputDim(outW.value)
    else if (
      outLock.value &&
      Number.isFinite(outH.value) &&
      outH.value > 0 &&
      lastOutRatio.value !== null
    ) {
      outW.value = clampOutputDim(Math.round(outH.value * lastOutRatio.value))
    }
  } else {
    if (Number.isFinite(outH.value)) outH.value = clampOutputDim(outH.value)
    else if (
      outLock.value &&
      Number.isFinite(outW.value) &&
      outW.value > 0 &&
      lastOutRatio.value !== null
    ) {
      outH.value = clampOutputDim(Math.round(outW.value / lastOutRatio.value))
    }
  }
  syncOutTexts()
  trackOutRatio()
  clearShiftHeld()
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

// ---------- two-step output pipeline ----------

/**
 * Native-resolution crop, then (only when the target differs from the
 * returned canvas's actual size) a plain `drawImage` onto a fresh
 * outW×outH canvas. Compares against the returned canvas, not the
 * rounded cropW/cropH state.
 */
function buildOutputCanvas(outWpx: number, outHpx: number): HTMLCanvasElement | null {
  if (!cropper) return null
  const cropCanvas = cropper.getCroppedCanvas({ imageSmoothingQuality: 'high' })
  if (!cropCanvas) return null
  if (cropCanvas.width === outWpx && cropCanvas.height === outHpx) return cropCanvas
  const canvas = document.createElement('canvas')
  canvas.width = outWpx
  canvas.height = outHpx
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(cropCanvas, 0, 0, outWpx, outHpx)
  return canvas
}

/** Produce the processed PNG for the current image and persist it. */
async function saveCurrent(): Promise<string | null> {
  if (!src.value) return null
  // Non-finite (NaN, e.g. an empty field — the output handlers keep NaN
  // rather than coercing to 0) or <= 0 → toast and abort. Finite
  // out-of-range values (> 4096) are silently clamped, matching the old
  // saveCurrent() behavior.
  if (!Number.isFinite(outW.value) || !Number.isFinite(outH.value) || outW.value <= 0 || outH.value <= 0) {
    toast('Enter a valid width and height', 'error')
    return null
  }
  const w = clampOutputDim(outW.value)
  const h = clampOutputDim(outH.value)
  const canvas = buildOutputCanvas(w, h)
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
// Single watcher on the crop plane (incl. position) + the output plane.
// Not `cropend`: pointer-up only — rotate / zoom / numeric edits /
// "Full image" never fire it. During a preview-handle drag the watcher
// returns early (draggingOutput) and the preview box tracks the live
// outW/outH via CSS `aspect-ratio` instead of re-rendering per frame.
let previewTimer: ReturnType<typeof setTimeout> | null = null

function regeneratePreview(): void {
  if (draggingOutput.value) return
  if (!cropper || !ready.value) return
  const w = clampOutputDim(outW.value)
  const h = clampOutputDim(outH.value)
  const canvas = buildOutputCanvas(w, h)
  previewSrc.value = canvas ? canvas.toDataURL('image/png') : ''
}

watch(
  [cropW, cropH, cropX, cropY, outW, outH],
  () => {
    if (draggingOutput.value) return
    if (previewTimer) clearTimeout(previewTimer)
    previewTimer = setTimeout(regeneratePreview, 200)
  },
  { immediate: false }
)

// ---------- preview corner-handle drag ----------
// Resizes the OUTPUT by dragging the preview's bottom-right handle. The
// display scale (displayedWidth / outW) is read ONCE at drag start, so
// the mapping is a constant px-per-px rate even when a width/height cap
// makes the live scale drift. Linked (outLock || Shift) → horizontal
// delta drives outW and outH follows from the start-of-drag ratio;
// unlinked → only outW changes.
let dragStart: { x: number; scale: number; outW: number; outH: number } | null = null

function onPreviewHandleDown(e: PointerEvent): void {
  if (!previewImg.value || !Number.isFinite(outW.value) || !Number.isFinite(outH.value)) return
  const rect = previewImg.value.getBoundingClientRect()
  if (!rect.width) return
  dragStart = { x: e.clientX, scale: rect.width / outW.value, outW: outW.value, outH: outH.value }
  draggingOutput.value = true
  ;(e.target as Element).setPointerCapture(e.pointerId)
  e.preventDefault()
}

function onPreviewHandleMove(e: PointerEvent): void {
  if (!dragStart || !draggingOutput.value) return
  const deltaPx = e.clientX - dragStart.x
  const newW = clampOutputDim(Math.round(dragStart.outW + deltaPx / dragStart.scale))
  outW.value = newW
  outWText.value = String(newW)
  if (outLock.value || e.shiftKey) {
    const linked = linkedOutputDim(newW, 'width', dragStart.outW, dragStart.outH)
    if (linked !== null) {
      outH.value = linked
      outHText.value = String(linked)
    }
  }
  trackOutRatio()
}

function endPreviewHandleDrag(e: PointerEvent): void {
  if (!dragStart) return
  dragStart = null
  draggingOutput.value = false
  try {
    ;(e.target as Element).releasePointerCapture(e.pointerId)
  } catch {
    // Capture may already be released; the flag clearing is what matters.
  }
  regeneratePreview()
}

onBeforeUnmount(() => {
  if (previewTimer) clearTimeout(previewTimer)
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
        <!-- Crop plane -->
        <div class="rz-section">Crop size</div>
        <div class="rz-dims">
          <label class="rz-field">
            <span>Width</span>
            <input
              ref="cropWInput"
              :value="cropWText"
              type="number"
              :min="16"
              @input="onCropWidthInput($event)"
              @blur="onCropInputBlur()"
            />
          </label>
          <label class="rz-field">
            <span>Height</span>
            <input
              ref="cropHInput"
              :value="cropHText"
              type="number"
              :min="16"
              @input="onCropHeightInput($event)"
              @blur="onCropInputBlur()"
            />
          </label>
        </div>
        <label class="rz-lock">
          <input :checked="cropLock" type="checkbox" @change="toggleCropLock()" />
          <span>Lock crop aspect ratio</span>
        </label>
        <div class="rz-hint-text">Drag the box to resize. Hold Shift while dragging to lock the ratio for that drag.</div>

        <!-- Output plane -->
        <div class="rz-section">Output size</div>
        <div class="rz-dims">
          <label class="rz-field">
            <span>Width</span>
            <input
              ref="outWInput"
              :value="outWText"
              type="number"
              :min="OUTPUT_MIN"
              :max="OUTPUT_MAX"
              @input="onOutWidthInput($event)"
              @blur="onOutInputBlur('width')"
            />
          </label>
          <label class="rz-field">
            <span>Height</span>
            <input
              ref="outHInput"
              :value="outHText"
              type="number"
              :min="OUTPUT_MIN"
              :max="OUTPUT_MAX"
              @input="onOutHeightInput($event)"
              @blur="onOutInputBlur('height')"
            />
          </label>
        </div>
        <label class="rz-lock">
          <input v-model="outLock" type="checkbox" />
          <span>Lock output aspect ratio</span>
        </label>
        <div class="rz-hint-text">Hold Shift while typing to link the fields temporarily.</div>
        <div class="rz-actions">
          <button class="rz-btn" type="button" @click="useCropSize()">Use crop size</button>
        </div>
        <div v-if="stretchWarning" class="rz-warn">Output will be stretched</div>
        <div v-if="previewSrc" class="rz-preview-wrap">
          <div class="rz-preview">
            <img
              ref="previewImg"
              :src="previewSrc"
              alt="Preview"
              :style="draggingOutput ? { aspectRatio: `${outW} / ${outH}` } : undefined"
            />
            <div
              class="rz-handle"
              title="Drag to resize output"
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
        <div class="rz-hint-text">Zoom: {{ zoomPct }}% · Scroll over the image to zoom</div>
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
