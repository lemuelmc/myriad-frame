<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
/**
 * Recursive session/folder tree (plans/session-folders.md).
 *
 * Renders one tree level (folders first, then sessions) and recurses into
 * expanded folders. Native HTML5 drag & drop: rows are draggable, folder
 * rows + the "top level" strip are drop targets with an insertion indicator.
 * All mutations go through the sessions store; DnD is disabled while a
 * search query is active (the parent renders the flat list instead).
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { Session, SessionFolder } from '@shared/types'
import { useGenerationStore } from '../stores/generation'
import { useSessionsStore } from '../stores/sessions'
import { toast } from '../toast'

const props = defineProps<{
  /** The folder whose children to render; null = top level. */
  folderId: string | null
  /** Depth below the sidebar root (0 = top-level rows). */
  depth: number
  /** Expanded folder ids (shared Set from the parent Sidebar). */
  expanded: Set<string>
  /** DnD disabled (search active). */
  dndDisabled: boolean
  /** The folder currently being dragged (for invalid-target dimming). */
  draggingFolderId: string | null
  /** Increment to trigger the inline folder rename for renameRequestFolderId
   *  (from the Sidebar context menu; the root instance only consumes it). */
  renameRequestToken: number
  /** The folder id to start renaming when renameRequestToken changes. */
  renameRequestFolderId: string | null
  /** Increment to trigger the inline session rename for sessionRenameRequestId
   *  (from the Sidebar context menu; every instance checks its own level —
   *  only the one holding the session responds). */
  sessionRenameRequestToken: number
  /** The session id to start renaming when sessionRenameRequestToken changes. */
  sessionRenameRequestId: string | null
}>()

const emit = defineEmits<{
  selectSession: [id: string]
  deleteSession: [id: string]
  contextMenu: [args: [e: MouseEvent, kind: 'session' | 'folder', id: string]]
  createSessionHere: [folderId: string | null]
  renameFolder: [id: string]
  deleteFolder: [id: string]
  createSubfolder: [folderId: string | null]
  dragStart: [kind: 'session' | 'folder', id: string]
  dragEnd: []
}>()

const sessionsStore = useSessionsStore()
const genStore = useGenerationStore()

 // ---- local rename state (folder + session rows) ----
 // Both rename inputs live inside v-for loops, so Vue collects their template
 // refs into an ARRAY (the ref type is (HTMLInputElement | null)[]), not a
 // single element — calling .focus() on the array threw
 // "renameSessionEl.value?.focus is not a function". Focus via the array's
 // first mounted element instead.
 const renameFolderEl = ref<(HTMLInputElement | null)[]>([])
 const renameSessionEl = ref<(HTMLInputElement | null)[]>([])

 function focusRenameEl(el: Ref<(HTMLInputElement | null)[]>): void {
   const input = el.value[0]
   if (input) {
     input.focus()
     input.select()
   }
 }

 const renamingFolderId = ref<string | null>(null)
 const renameFolderValue = ref('')

 const renamingSessionId = ref<string | null>(null)
 const renameSessionValue = ref('')

const children = computed(() => sessionsStore.childrenOf(props.folderId))
const folders = computed(() => sessionsStore.sortedFolders(props.folderId))
const sessions = computed(() => sessionsStore.sortedSessions(props.folderId))

function isExpanded(id: string): boolean {
  return props.expanded.has(id)
}
function toggleExpand(id: string): void {
  if (props.expanded.has(id)) props.expanded.delete(id)
  else props.expanded.add(id)
}

function startFolderRename(f: SessionFolder): void {
  renamingFolderId.value = f.id
  renameFolderValue.value = f.name
  // Focus after render (nextTick waits for the conditional input to mount).
  void nextTick(() => focusRenameEl(renameFolderEl))
}
async function confirmFolderRename(): Promise<void> {
  const id = renamingFolderId.value
  renamingFolderId.value = null
  if (!id) return
  const name = renameFolderValue.value.trim()
  if (!name) return
  try {
    await sessionsStore.renameFolder(id, name)
  } catch (err) {
    toast(`Failed to rename folder: ${(err as Error).message}`, 'error')
  }
}

function startSessionRename(s: Session): void {
  renamingSessionId.value = s.id
  renameSessionValue.value = s.name
  // Focus after render (nextTick waits for the conditional input to mount).
  void nextTick(() => focusRenameEl(renameSessionEl))
}
async function confirmSessionRename(): Promise<void> {
  const id = renamingSessionId.value
  renamingSessionId.value = null
  if (!id) return
  const name = renameSessionValue.value.trim()
  if (!name) return
  try {
    await sessionsStore.rename(id, name)
  } catch (err) {
    toast(`Failed to rename session: ${(err as Error).message}`, 'error')
  }
}

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// ---------- drag & drop (native HTML5, zero deps) ----------

/** The payload currently in flight (set on dragstart by this component). */
interface DragPayload {
  kind: 'session' | 'folder'
  id: string
}
let dragPayload: DragPayload | null = null

/** Drop-target highlight state: the folder id (or '__root__') currently hovered. */
const dropTarget = ref<string | null>(null)
/** Insertion indicator within the hovered target: the sibling index. */
const dropIndex = ref<number>(0)

function onDragStart(e: DragEvent, kind: 'session' | 'folder', id: string): void {
  if (props.dndDisabled) {
    e.preventDefault()
    return
  }
  dragPayload = { kind, id }
  e.dataTransfer?.setData('application/x-myriad-item', JSON.stringify({ kind, id }))
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  emit('dragStart', kind, id)
}

/** A folder cannot be dropped into itself or any of its descendants. */
function isInvalidFolderTarget(folderId: string): boolean {
  if (!props.draggingFolderId) return false
  if (folderId === props.draggingFolderId) return true
  // Walk up from the candidate target: if the dragged folder is among the
  // target's ancestors, dropping would create a cycle.
  const byId = new Map(sessionsStore.folders.map((f) => [f.id, f]))
  let cur = byId.get(folderId)
  const guard = new Set<string>()
  while (cur && cur.parentId && !guard.has(cur.parentId)) {
    guard.add(cur.parentId)
    if (cur.parentId === props.draggingFolderId) return true
    cur = byId.get(cur.parentId)
  }
  return false
}

/**
 * Compute the insertion index from the pointer Y over the target level's
 * rows: count sibling rows whose vertical midpoint is above the pointer.
 */
function insertionIndex(e: DragEvent, levelFolderId: string | null): number {
  const container = (e.currentTarget as HTMLElement)?.closest('.tree-level')
  if (!container) return 0
  const rows = Array.from(container.querySelectorAll<HTMLElement>('.tree-row'))
  const y = e.clientY
  let idx = 0
  for (const row of rows) {
    // Skip rows that belong to a nested level (their own .tree-level).
    if (row.closest('.tree-level') !== container) continue
    const r = row.getBoundingClientRect()
    if (y > r.top + r.height / 2) idx++
  }
  void levelFolderId
  return idx
}

function onDragOver(e: DragEvent, targetFolderId: string | null, valid: boolean): void {
  if (!dragPayload || props.dndDisabled || !valid) return
  e.preventDefault()
  e.dataTransfer!.dropEffect = 'move'
  dropTarget.value = targetFolderId ?? '__root__'
  dropIndex.value = insertionIndex(e, targetFolderId)
}

function onDragLeave(e: DragEvent): void {
  // Only clear when actually leaving the row element.
  const rel = e.relatedTarget as Node | null
  if (rel && (e.currentTarget as Node).contains(rel)) return
  dropTarget.value = null
}

async function onDrop(e: DragEvent, targetFolderId: string | null, valid: boolean): Promise<void> {
  e.preventDefault()
  e.stopPropagation()
  const target = dropTarget.value
  const index = dropIndex.value
  dropTarget.value = null
  dropIndex.value = 0
  if (!dragPayload || props.dndDisabled || !valid) return
  const { kind, id } = dragPayload
  dragPayload = null
  // Drop on self / same position → no-op.
  if (kind === 'folder' && id === targetFolderId) return
  try {
    await sessionsStore.moveItem({ kind, id, targetFolderId, index })
  } catch (err) {
    toast(`Move failed: ${(err as Error).message}`, 'error')
  }
}

function onDragEnd(): void {
  dragPayload = null
  dropTarget.value = null
  dropIndex.value = 0
  emit('dragEnd')
}

// Root instance only: the Sidebar asks for an inline folder rename by
// bumping the request token; nested instances ignore it (folderId check).
watch(
  () => props.renameRequestToken,
  () => {
    const id = props.renameRequestFolderId
    if (!id || props.folderId !== null) return
    const f = sessionsStore.folders.find((x) => x.id === id)
    if (f) startFolderRename(f)
  }
)

// Any instance: the Sidebar asks for an inline session rename by bumping the
// request token; the instance whose level holds the session responds.
watch(
  () => props.sessionRenameRequestToken,
  () => {
    const id = props.sessionRenameRequestId
    if (!id) return
    const s = sessions.value.find((x) => x.id === id)
    if (s) startSessionRename(s)
  }
)

function isRowTarget(key: string | null): boolean {
  return dropTarget.value === (key ?? '__root__')
}
</script>

<template>
  <div class="tree-level">
    <!-- Folders at this level; each expanded folder's nested level renders
         immediately after its row so children stay under the right parent. -->
    <template v-for="f in folders" :key="f.id">
    <div
      class="tree-row folder"
      :class="{ active: false, 'drop-target': isRowTarget(f.id), 'invalid-target': isInvalidFolderTarget(f.id) }"
      :style="{ paddingLeft: 8 + props.depth * 14 + 'px' }"
      :draggable="!props.dndDisabled && renamingFolderId !== f.id"
      @dragstart="onDragStart($event, 'folder', f.id)"
      @dragend="onDragEnd()"
      @dragover="onDragOver($event, f.id, !isInvalidFolderTarget(f.id))"
      @dragleave="onDragLeave($event)"
      @drop="onDrop($event, f.id, !isInvalidFolderTarget(f.id))"
      @click="toggleExpand(f.id)"
      @contextmenu.prevent="emit('contextMenu', [$event, 'folder', f.id])"
    >
      <template v-if="renamingFolderId === f.id">
        <input
          ref="renameFolderEl"
          v-model="renameFolderValue"
          class="rename-input"
          @click.stop
          @keyup.enter="confirmFolderRename()"
          @blur="confirmFolderRename()"
        />
      </template>
      <template v-else>
        <svg
          class="chevron"
          :class="{ open: isExpanded(f.id) }"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
        <svg class="folder-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
        <div class="session-name" @dblclick.stop="startFolderRename(f)">{{ f.name }}</div>
        <div class="folder-actions" @click.stop>
          <button class="icon" title="New session here" @click="emit('createSessionHere', f.id)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
          <button class="icon" title="New subfolder" @click="emit('createSubfolder', f.id)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
              <path d="M12 11v6M9 14h6" />
            </svg>
          </button>
          <button class="icon" title="Rename" @click="startFolderRename(f)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            </svg>
          </button>
          <button class="icon" title="Delete" @click="emit('deleteFolder', f.id)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
            </svg>
          </button>
        </div>
      </template>
    </div>

    <!-- Nested levels for expanded folders -->
    <SessionTree
      v-if="isExpanded(f.id)"
      :folder-id="f.id"
      :depth="props.depth + 1"
      :expanded="props.expanded"
      :dnd-disabled="props.dndDisabled"
      :dragging-folder-id="props.draggingFolderId"
      :rename-request-token="props.renameRequestToken"
      :rename-request-folder-id="props.renameRequestFolderId"
      :session-rename-request-token="props.sessionRenameRequestToken"
      :session-rename-request-id="props.sessionRenameRequestId"
      @select-session="emit('selectSession', $event)"
      @delete-session="emit('deleteSession', $event)"
      @context-menu="(args) => emit('contextMenu', args)"
      @create-session-here="emit('createSessionHere', $event)"
      @rename-folder="emit('renameFolder', $event)"
      @delete-folder="emit('deleteFolder', $event)"
      @create-subfolder="emit('createSubfolder', $event)"
      @drag-start="(kind, id) => emit('dragStart', kind, id)"
      @drag-end="emit('dragEnd')"
    />
    </template>

    <!-- Sessions at this level -->
    <div
      v-for="(s, idx) in sessions"
      :key="s.id"
      class="tree-row session-row"
      :class="{ active: s.id === sessionsStore.activeId, 'drop-target': isRowTarget(props.folderId) && dropIndex === idx }"
      :style="{ paddingLeft: 8 + props.depth * 14 + 'px' }"
      :draggable="!props.dndDisabled && renamingSessionId !== s.id"
      @dragstart="onDragStart($event, 'session', s.id)"
      @dragend="onDragEnd()"
      @click="emit('selectSession', s.id)"
      @dblclick.stop="startSessionRename(s)"
      @contextmenu.prevent="emit('contextMenu', [$event, 'session', s.id])"
    >
      <template v-if="renamingSessionId === s.id">
        <input
          ref="renameSessionEl"
          v-model="renameSessionValue"
          class="rename-input"
          @click.stop
          @keyup.enter="confirmSessionRename()"
          @blur="confirmSessionRename()"
        />
      </template>
      <template v-else>
        <div class="session-name">{{ s.name }}</div>
        <div class="session-meta faint">
          <span v-if="genStore.gens[s.id]" class="gen-dot" title="Generating…"></span>
          {{ fmtDate(s.updatedAt) }} · {{ s.messages.length }} msg
        </div>
      </template>
      <div class="session-actions" @click.stop>
        <button class="icon" title="Rename" @click="startSessionRename(s)">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
          </svg>
        </button>
        <button class="icon" title="Delete" @click="emit('deleteSession', s.id)">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Insertion indicator within this level (folders + sessions rows) -->
    <div
      v-if="isRowTarget(props.folderId)"
      class="drop-indicator"
      :style="{ marginLeft: 8 + props.depth * 14 + 'px' }"
    ></div>
  </div>
</template>

<style scoped>
.tree-level {
  position: relative;
}
.tree-row {
  position: relative;
  padding: 6px 10px 6px 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  margin-bottom: 2px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.tree-row:hover {
  background: var(--bg-hover);
}
.tree-row.active {
  background: var(--bg-panel);
  box-shadow: inset 2px 0 0 var(--accent);
}
.tree-row.folder {
  font-weight: 600;
}
.tree-row.invalid-target {
  opacity: 0.4;
}
.tree-row.drop-target {
  outline: 1px dashed var(--accent);
  outline-offset: -1px;
}
.chevron {
  flex-shrink: 0;
  transition: transform 0.12s;
  color: var(--text-dim);
}
.chevron.open {
  transform: rotate(90deg);
}
.folder-icon {
  flex-shrink: 0;
  color: var(--text-dim);
}
.session-row .session-name {
  flex: 1;
  min-width: 0;
}
.session-meta {
  font-size: 11px;
  flex-shrink: 0;
}
/* Reused conventions from the old Sidebar session rows. */
.session-name {
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gen-dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  margin-right: 4px;
  vertical-align: -1px;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: gen-dot-spin 0.9s linear infinite;
}
@keyframes gen-dot-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .gen-dot {
    animation: none;
  }
}
.folder-actions,
.session-actions {
  position: absolute;
  top: 6px;
  right: 8px;
  display: none;
  gap: 2px;
  background: var(--bg-panel);
  border-radius: var(--radius-sm);
  padding: 2px;
}
.tree-row:hover .folder-actions,
.tree-row:hover .session-actions {
  display: flex;
}
.tree-row:hover .session-name,
.tree-row:hover .session-meta {
  padding-right: 60px;
}
.rename-input {
  flex: 1;
  min-width: 0;
  width: 100%;
  font-size: 13px;
  padding: 3px 6px;
}
.drop-indicator {
  height: 2px;
  margin: 2px 8px 4px;
  background: var(--accent);
  border-radius: 1px;
}
</style>