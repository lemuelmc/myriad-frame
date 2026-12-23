<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  path: string
  alt?: string
  /** thumbnail edge length in px (square, object-fit: cover) */
  max?: number
}>()

const size = computed(() => props.max ?? 72)
const thumb = ref('')
let reqToken = 0

// Poster frame via the bundled ffmpeg (app:extractFramePreview returns a
// downscaled JPEG data URL). Prefer t=0.5s (skips black/blank first frames on
// many clips); fall back to t=0 for very short sources, then to the glyph
// placeholder when ffmpeg is unavailable or extraction fails.
async function loadThumb(): Promise<void> {
  const token = ++reqToken
  let url: string | null = null
  try {
    url = await window.api.extractFramePreview(props.path, 0.5)
  } catch {
    url = null
  }
  if (!url && token === reqToken) {
    try {
      url = await window.api.extractFramePreview(props.path, 0)
    } catch {
      url = null
    }
  }
  if (token === reqToken) thumb.value = url ?? ''
}

watch(() => props.path, loadThumb, { immediate: true })

onBeforeUnmount(() => {
  reqToken++
})
</script>

<template>
  <div v-if="thumb" class="video-thumb" :style="{ width: size + 'px', height: size + 'px' }">
    <img :src="thumb" :alt="alt ?? 'video'" />
    <span class="play-badge" aria-hidden="true"></span>
  </div>
  <div v-else class="video-thumb video-thumb-fallback" :style="{ width: size + 'px', height: size + 'px' }">
    <span class="play-glyph">▶</span>
  </div>
</template>

<style scoped>
.video-thumb {
  position: relative;
  line-height: 0;
}
.video-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: var(--radius);
}
.play-badge {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.35);
  pointer-events: none;
}
.play-badge::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 55%;
  transform: translate(-50%, -50%);
  border-style: solid;
  border-width: 6px 0 6px 10px;
  border-color: transparent transparent transparent #fff;
}
.video-thumb-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text-faint);
  line-height: 1;
}
.play-glyph {
  font-size: 16px;
}
</style>
