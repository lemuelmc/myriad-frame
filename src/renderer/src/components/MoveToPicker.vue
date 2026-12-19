<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
/**
 * "Move to…" folder-tree picker modal (plans/session-folders.md) — the
 * keyboard-accessible fallback for drag & drop. Lists the top level + nested
 * folders (indented per depth); selecting a row emits `pick(folderId)` —
 * null = top level. Escape / click-outside cancels.
 */
import { computed } from 'vue'
import type { SessionFolder } from '@shared/types'
import { useSessionsStore } from '../stores/sessions'

const props = defineProps<{
  /** The item being moved — excluded from the picker so it can't target itself. */
  kind: 'session' | 'folder'
  id: string
}>()

const emit = defineEmits<{ pick: [folderId: string | null]; cancel: [] }>()

const sessionsStore = useSessionsStore()

interface PickerRow {
  folder: SessionFolder
  depth: number
}

/** Flatten the folder tree (parents first, depth-first, siblings sorted like
 *  the tree) into an indented list; the moved folder and its descendants are
 *  excluded so the picker can never propose an invalid (cyclic) target. */
const rows = computed<PickerRow[]>(() => {
  const out: PickerRow[] = []
  const excluded = new Set<string>()
  if (props.kind === 'folder') {
    excluded.add(props.id)
    const stack = [props.id]
    while (stack.length) {
      const cur = stack.pop() as string
      for (const f of sessionsStore.folders) {
        if (f.parentId === cur && !excluded.has(f.id)) {
          excluded.add(f.id)
          stack.push(f.id)
        }
      }
    }
  }
  const walk = (parentId: string | null, depth: number): void => {
    for (const f of sessionsStore.sortedFolders(parentId)) {
      if (excluded.has(f.id)) continue
      out.push({ folder: f, depth })
      walk(f.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
})
</script>

<template>
  <div class="picker-backdrop" @click.self="emit('cancel')">
    <div class="picker" role="dialog" aria-modal="true" aria-label="Move to folder" @keydown.esc="emit('cancel')">
      <p class="picker-title">Move to…</p>
      <div class="picker-list" tabindex="0" @keydown.esc="emit('cancel')">
        <button class="picker-row top" @click="emit('pick', null)">Top level</button>
        <button
          v-for="r in rows"
          :key="r.folder.id"
          class="picker-row"
          :style="{ paddingLeft: 10 + r.depth * 16 + 'px' }"
          @click="emit('pick', r.folder.id)"
        >
          <svg class="picker-folder-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
          </svg>
          {{ r.folder.name }}
        </button>
      </div>
      <div class="picker-actions">
        <button class="cancel" @click="emit('cancel')">Cancel</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.picker-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1750;
}
.picker {
  width: min(360px, 90vw);
  max-height: 60vh;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.picker-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.picker-list {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 60px;
  outline: none;
}
.picker-row {
  display: flex;
  align-items: center;
  gap: 6px;
  text-align: left;
  padding: 6px 8px;
  font-size: 13px;
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.picker-row:hover {
  background: var(--bg-hover);
}
.picker-row.top {
  color: var(--text-dim);
}
.picker-folder-icon {
  flex-shrink: 0;
  color: var(--text-dim);
}
.picker-actions {
  display: flex;
  justify-content: flex-end;
}
</style>