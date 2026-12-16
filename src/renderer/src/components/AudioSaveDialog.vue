<!--
 Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 Author: Lemuel Raganas
 License: Apache License 2.0 — permissive; allows use, modification, and distribution
 (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AudioConvertFormat } from '@shared/types'

const props = defineProps<{ path: string }>()
const emit = defineEmits<{
  close: []
  convert: [format: AudioConvertFormat, bitrateKbps?: number, outputDir?: string]
}>()

const format = ref<AudioConvertFormat>('mp3')
const bitrateKbps = ref<number>(192)
// Optional output folder — empty string = next to the source .wav. Picked via
// the native directory picker (window.api.pickDirectory, same as LoraDialog).
const outputDir = ref('')

async function browseOutputDir(): Promise<void> {
  const picked = await window.api.pickDirectory()
  if (picked) outputDir.value = picked
}
const BITRATES = [128, 192, 256, 320] as const
const FORMATS: { value: AudioConvertFormat; label: string }[] = [
  { value: 'mp3', label: 'MP3' },
  { value: 'flac', label: 'FLAC (lossless)' },
  { value: 'ogg', label: 'OGG (Vorbis)' },
  { value: 'm4a', label: 'M4A (AAC)' }
]

// The bitrate dropdown only applies to the lossy formats — FLAC is lossless.
function isLossy(f: AudioConvertFormat): boolean {
  return f !== 'flac'
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Convert & save audio">
      <header class="dialog-header">
        <h2>Convert & save as…</h2>
        <button class="icon close" title="Close" aria-label="Close" @click="emit('close')">×</button>
      </header>

      <div class="dialog-body">
        <p class="faint">{{ props.path }}</p>

        <label class="row">
          <span>Format</span>
          <select v-model="format">
            <option v-for="f in FORMATS" :key="f.value" :value="f.value">{{ f.label }}</option>
          </select>
        </label>

        <label v-if="isLossy(format)" class="row">
          <span>Bitrate</span>
          <select v-model="bitrateKbps">
            <option v-for="b in BITRATES" :key="b" :value="b">{{ b }} kbps</option>
          </select>
        </label>

        <label class="row">
          <span>Folder</span>
          <span class="dir-name" :title="outputDir || 'Next to the original WAV'">
            {{ outputDir || 'Next to the original WAV' }}
          </span>
          <button class="dir-browse" @click="browseOutputDir()">Browse…</button>
          <button
            v-if="outputDir"
            class="dir-clear"
            title="Reset to next to the original"
            @click="outputDir = ''"
          >
            ×
          </button>
        </label>

        <p class="faint">
          The converted file is written to the chosen folder (or next to the
          original WAV) — the source is always kept.
        </p>
      </div>

      <footer class="dialog-footer">
        <button @click="emit('close')">Cancel</button>
        <button
          class="primary"
          @click="
            emit('convert', format, isLossy(format) ? bitrateKbps : undefined, outputDir || undefined)
          "
        >
          Convert
        </button>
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
  width: min(420px, 92vw);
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
.row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.row > span {
  flex: 0 0 70px;
  font-size: 13px;
}
.row select {
  flex: 1;
  background: var(--bg);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 6px 8px;
  font-size: 13px;
}
.row .dir-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.row .dir-browse,
.row .dir-clear {
  flex: 0 0 auto;
  font-size: 12px;
  padding: 4px 8px;
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
}
</style>