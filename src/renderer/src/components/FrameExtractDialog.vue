<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { toast } from '../toast'
import { useGeneratedImageAs } from '../composerImageActions'

const props = defineProps<{
  path: string
  allowInput?: boolean
  allowReference?: boolean
}>()
const emit = defineEmits<{ close: [] }>()

// Streamable containers (mp4/webm/mov) play inline through the media:// URL
// and scrub natively via the <video> element; Motion-JPEG .avi cannot be
// decoded by Chromium, so it uses a slider + debounced ffmpeg preview.
const isStreamable = /\.(mp4|webm|mov)$/i.test(props.path)

// ---------- shared state ----------
const mediaUrl = ref('')
const duration = ref(0)
const currentTime = ref(0)
const extracting = ref(false)
const videoEl = ref<HTMLVideoElement | null>(null)
const sliderEl = ref<HTMLInputElement | null>(null)
const scrubbing = ref(false) // slider drag in progress (pauses playback)

// ---------- avi probe state ----------
const probeFps = ref<number | undefined>(undefined)
const previewUrl = ref('')
let previewTimer: ReturnType<typeof setTimeout> | null = null

// ---------- frame stepping ----------
// Streamable: flat ±0.04 s (~25 fps) — the sampling.json frame_rate default
// is the best hint when known, but this keeps the dialog self-contained.
// Avi: ±1/fps when fps is known, else ±0.1 s.
const stepSize = computed(() => {
  if (isStreamable) return 0.04
  return probeFps.value && probeFps.value > 0 ? 1 / probeFps.value : 0.1
})

function fmtTime(t: number): string {
  const s = Math.max(0, t)
  const m = Math.floor(s / 60)
  const sec = (s % 60).toFixed(1)
  return `${m}:${sec.padStart(4, '0')}`
}

// ---------- streamable branch ----------
function onLoadedMetadata(): void {
  if (videoEl.value) duration.value = videoEl.value.duration
}

function onTimeUpdate(): void {
  if (videoEl.value && !scrubbing.value) {
    currentTime.value = videoEl.value.currentTime
  }
}

function onSliderInput(): void {
  if (sliderEl.value) {
    const t = parseFloat(sliderEl.value.value)
    currentTime.value = t
    if (videoEl.value) {
      videoEl.value.currentTime = t
    }
  }
}

function onSliderMouseDown(): void {
  scrubbing.value = true
  if (videoEl.value) videoEl.value.pause()
}

function onSliderMouseUp(): void {
  scrubbing.value = false
}

// ---------- avi branch ----------
let aviDebounceId: ReturnType<typeof setTimeout> | null = null

function scheduleAviPreview(): void {
  if (aviDebounceId) clearTimeout(aviDebounceId)
  aviDebounceId = setTimeout(async () => {
    if (duration.value > 0 && currentTime.value <= duration.value) {
      const url = await window.api.extractFramePreview(props.path, currentTime.value)
      if (url) previewUrl.value = url
    }
  }, 150)
}

watch(currentTime, () => {
  if (!isStreamable) scheduleAviPreview()
})

// ---------- frame stepping ----------
function stepFrame(delta: number): void {
  const t = Math.max(0, Math.min(duration.value, currentTime.value + delta * stepSize.value))
  currentTime.value = t
  if (videoEl.value) videoEl.value.currentTime = t
}

// ---------- extract ----------
// Extract to data/media/frames/ (for input/reference modes)
async function extractToFramesDir(): Promise<string | null> {
  if (extracting.value || duration.value <= 0) return null
  extracting.value = true
  try {
    const t = isStreamable && videoEl.value ? videoEl.value.currentTime : currentTime.value
    const saved = await window.api.extractFrame(props.path, t)
    if (!saved) {
      toast('Frame extraction failed — details in Settings → Logs', 'error', 6000)
      return null
    }
    return saved
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 6000)
    return null
  } finally {
    extracting.value = false
  }
}

// Extract as… (native save dialog)
async function extractAsSave(): Promise<void> {
  if (extracting.value || duration.value <= 0) return
  extracting.value = true
  try {
    const t = isStreamable && videoEl.value ? videoEl.value.currentTime : currentTime.value
    // First extract to the frames dir, then use saveMediaFile to let the user choose
    const tempPath = await window.api.extractFrame(props.path, t)
    if (!tempPath) {
      toast('Frame extraction failed — details in Settings → Logs', 'error', 6000)
      return
    }
    const saved = await window.api.saveMediaFile(tempPath)
    if (!saved) {
      // User canceled the save dialog — stay open, no toast needed.
      return
    }
    toast('Frame saved', 'ok', 5000, {
      label: 'Open folder',
      run: () => {
        if (typeof window.api.showInFolder !== 'function') {
          toast('Restart the app to enable "Open folder"', 'error', 6000)
          return
        }
        window.api
          .showInFolder(saved)
          .then((ok) => {
            if (!ok) toast('File no longer exists', 'error')
          })
          .catch((err) => {
            toast(`Could not open folder: ${err instanceof Error ? err.message : String(err)}`, 'error', 6000)
          })
      }
    })
    emit('close')
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 6000)
  } finally {
    extracting.value = false
  }
}

// Extract as input — close the dialog FIRST so the confirm dialog ("Edit" /
// "Add as-is") and the resize editor get an unobstructed backdrop; awaiting
// the attach flow then keeps `extracting` set until it settles.
async function extractAsInput(): Promise<void> {
  const saved = await extractToFramesDir()
  if (!saved) return
  emit('close')
  try {
    await useGeneratedImageAs(saved, 'input')
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 6000)
  }
}

// Extract as reference — same close-first ordering as extractAsInput().
async function extractAsReference(): Promise<void> {
  const saved = await extractToFramesDir()
  if (!saved) return
  emit('close')
  try {
    await useGeneratedImageAs(saved, 'reference')
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 6000)
  }
}

// ---------- keyboard ----------
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown, true)
  if (isStreamable) {
    mediaUrl.value = await window.api.imageFromPath(props.path)
  } else {
    const meta = await window.api.probeVideo(props.path)
    if (meta) {
      duration.value = meta.durationSec
      probeFps.value = meta.fps
    }
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
  if (aviDebounceId) clearTimeout(aviDebounceId)
  if (previewTimer) clearTimeout(previewTimer)
})
</script>

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Extract video frame">
      <header class="dialog-header">
        <h2>Extract frame…</h2>
        <button class="icon close" title="Close" aria-label="Close" @click="emit('close')">×</button>
      </header>

      <div class="dialog-body">
        <p class="faint">{{ props.path }}</p>

        <!-- Streamable branch: inline <video> + synced slider -->
        <template v-if="isStreamable">
          <div v-if="mediaUrl" class="video-preview">
            <video ref="videoEl" :src="mediaUrl" controls preload="auto" @loadedmetadata="onLoadedMetadata" @timeupdate="onTimeUpdate" />
            <input
              ref="sliderEl"
              type="range"
              min="0"
              :max="duration"
              step="0.001"
              v-model="currentTime"
              @input="onSliderInput"
              @mousedown="onSliderMouseDown"
              @mouseup="onSliderMouseUp"
            />
            <div class="time-readout">{{ fmtTime(currentTime) }} / {{ fmtTime(duration) }}</div>
          </div>
          <div v-else class="empty-state">Media unavailable</div>
        </template>

        <!-- Avi branch: slider + debounced preview -->
        <template v-else>
          <div v-if="duration > 0" class="avi-preview">
            <img v-if="previewUrl" :src="previewUrl" alt="Frame preview" class="preview-img" />
            <div v-else class="preview-placeholder">Loading preview…</div>
            <input
              type="range"
              min="0"
              :max="duration"
              step="0.001"
              v-model="currentTime"
              @input="onSliderInput"
            />
            <div class="time-readout">{{ fmtTime(currentTime) }} / {{ fmtTime(duration) }}</div>
          </div>
          <div v-else class="empty-state">Probing video…</div>
        </template>

        <!-- Frame-step buttons -->
        <div class="step-row">
          <button :disabled="duration <= 0" @click="stepFrame(-1)">−1 frame</button>
          <button :disabled="duration <= 0" @click="stepFrame(1)">+1 frame</button>
        </div>
      </div>

      <footer class="dialog-footer">
        <button @click="emit('close')">Cancel</button>
        <button :disabled="extracting || duration <= 0" @click="extractAsSave">Extract as…</button>
        <button v-if="props.allowInput" :disabled="extracting || duration <= 0" @click="extractAsInput">Extract as input</button>
        <button v-if="props.allowReference" :disabled="extracting || duration <= 0" @click="extractAsReference">Extract as reference</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.dialog-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1500;
}
.dialog {
  width: min(560px, 92vw);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.dialog-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.dialog-header h2 {
  margin: 0;
  font-size: 16px;
}
.dialog-header .close {
  margin-left: auto;
}
.dialog-body {
  flex: 1;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}
.dialog-body .faint {
  margin: 0;
  font-size: 12px;
  word-break: break-all;
}
.video-preview,
.avi-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.video-preview video,
.avi-preview .preview-img {
  width: 100%;
  max-height: 320px;
  border-radius: var(--radius);
  background: var(--bg);
}
.avi-preview .preview-placeholder {
  width: 100%;
  height: 180px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg);
  border-radius: var(--radius);
  color: var(--fg-muted);
  font-size: 13px;
}
.avi-preview input[type='range'],
.video-preview input[type='range'] {
  width: 100%;
}
.time-readout {
  font-size: 12px;
  color: var(--fg-muted);
  text-align: right;
}
.step-row {
  display: flex;
  gap: 8px;
}
.step-row button {
  flex: 1;
}
.empty-state {
  padding: 40px 20px;
  text-align: center;
  color: var(--fg-muted);
  font-size: 13px;
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
}
</style>