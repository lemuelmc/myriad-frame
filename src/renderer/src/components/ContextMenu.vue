<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
/**
 * Lightweight right-click context menu (plans/session-folders.md).
 *
 * Absolutely positioned at the pointer; closes on click-outside / Escape /
 * item select. Rendered by the parent (Sidebar) inside a teleported
 * container so it is never clipped by the sidebar's scroll overflow.
 */
import { onBeforeUnmount, onMounted } from 'vue'

export interface ContextMenuItem {
  label: string
  danger?: boolean
  action: () => void
}

const props = defineProps<{
  x: number
  y: number
  items: ContextMenuItem[]
}>()

const emit = defineEmits<{ close: [] }>()

function onGlobalPointer(e: PointerEvent): void {
  // Click-outside (and any pointer activity outside the menu) closes it.
  if (!(e.target instanceof Node) || !(e.target.closest('.ctx-menu'))) emit('close')
}
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('pointerdown', onGlobalPointer, true)
  window.addEventListener('keydown', onKeydown, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onGlobalPointer, true)
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <Teleport to="body">
    <div class="ctx-menu" :style="{ left: props.x + 'px', top: props.y + 'px' }" @click.stop>
      <button
        v-for="(item, i) in props.items"
        :key="i"
        class="ctx-item"
        :class="{ danger: item.danger }"
        @click="item.action(); emit('close')"
      >
        {{ item.label }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: 1900;
  min-width: 160px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ctx-item {
  text-align: left;
  padding: 6px 10px;
  font-size: 13px;
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--text);
  cursor: pointer;
}
.ctx-item:hover {
  background: var(--bg-hover);
}
.ctx-item.danger {
  color: var(--danger);
}
</style>