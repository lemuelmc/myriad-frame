/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { defineStore } from 'pinia'
import type { MovePayload, Session, SessionFolder, SessionInputs } from '@shared/types'

export const useSessionsStore = defineStore('sessions', {
  state: () => ({
    sessions: [] as Session[],
    /** Flat folder index (plans/session-folders.md) — the tree is a pure projection. */
    folders: [] as SessionFolder[],
    activeId: null as string | null
  }),
  getters: {
    active(): Session | null {
      return this.sessions.find((s) => s.id === this.activeId) ?? null
    },
    lastGeneratedImage(): string | undefined {
      const s = this.active
      if (!s) return undefined
      for (let i = s.messages.length - 1; i >= 0; i--) {
        const m = s.messages[i]
        if (m.role === 'assistant' && m.image) {
          // Video outputs (Motion-JPEG .avi from vid_gen) cannot serve as a
          // chained init/reference image — sd-cli decodes neither — so the
          // chain stays empty rather than feeding a video path downstream
          // (the getter also feeds the inpaint/outpaint/paint backgrounds).
          return /\.(mp4|avi|webm|mov)$/i.test(m.image.path) ? undefined : m.image.path
        }
      }
      return undefined
    },
    /**
     * Folders + sessions for one tree level. `folderId` is resolved
     * defensively: an orphan folderId pointing at a deleted/missing folder is
     * treated as root (orphan-tolerant read, plans/session-folders.md).
     */
    childrenOf(): (folderId: string | null) => { folders: SessionFolder[]; sessions: Session[] } {
      const known = new Set(this.folders.map((f) => f.id))
      const resolve = (fid: string | null | undefined): string | null =>
        fid && known.has(fid) ? fid : null
      return (folderId: string | null) => ({
        folders: this.folders.filter((f) => resolve(f.parentId) === folderId),
        sessions: this.sessions.filter((s) => resolve(s.folderId) === folderId)
      })
    },
    /**
     * Sort one level's folders: manual `order` ascending (nulls after, by
     * createdAt ascending — oldest-created first).
     */
    sortedFolders(): (parentId: string | null) => SessionFolder[] {
      return (parentId: string | null) => {
        const items = this.folders.filter((f) => (f.parentId ?? null) === parentId)
        return [...items].sort((a, b) => {
          const ao = a.order
          const bo = b.order
          if (ao != null && bo != null) return ao - bo
          if (ao != null) return -1
          if (bo != null) return 1
          return a.createdAt - b.createdAt
        })
      }
    },
    /**
     * Sort one level's sessions: ordered sessions by `order` ascending, then
     * unordered sessions by `updatedAt` descending (most recent first — the
     * existing behavior preserved for untouched lists).
     */
    sortedSessions(): (parentId: string | null) => Session[] {
      const known = new Set(this.folders.map((f) => f.id))
      const resolve = (fid: string | null | undefined): string | null =>
        fid && known.has(fid) ? fid : null
      return (parentId: string | null) => {
        const items = this.sessions.filter((s) => resolve(s.folderId) === parentId)
        return [...items].sort((a, b) => {
          const ao = a.order
          const bo = b.order
          if (ao != null && bo != null) return ao - bo
          if (ao != null) return -1
          if (bo != null) return 1
          return b.updatedAt - a.updatedAt
        })
      }
    }
  },
  actions: {
    async load() {
      this.sessions = await window.api.sessionsList()
      this.folders = await window.api.sessionsFoldersList()
      if (!this.activeId && this.sessions.length > 0) this.activeId = this.sessions[0].id
      // First launch: no sessions AND no folders — create one so the user can
      // start typing immediately. When folders exist but zero sessions do, the
      // tree is NOT empty — no auto-create (plans/session-folders.md).
      if (!this.activeId && this.sessions.length === 0 && this.folders.length === 0) await this.create()
    },
    async create(name?: string, folderId?: string | null) {
      const s = await window.api.sessionsCreate(name, folderId ?? null)
      this.sessions.unshift(s)
      this.activeId = s.id
      return s
    },
    async rename(id: string, name: string) {
      const s = await window.api.sessionsRename(id, name)
      const i = this.sessions.findIndex((x) => x.id === id)
      if (i >= 0) this.sessions[i] = s
    },
    async remove(id: string) {
      await window.api.sessionsRemove(id)
      this.sessions = this.sessions.filter((s) => s.id !== id)
      if (this.activeId === id) this.activeId = this.sessions[0]?.id ?? null
    },
    async removeMessage(messageId: string) {
      if (!this.activeId) return
      const s = await window.api.sessionsRemoveMessage(this.activeId, messageId)
      const i = this.sessions.findIndex((x) => x.id === s.id)
      if (i >= 0) this.sessions[i] = s
    },
    async select(id: string) {
      this.activeId = id
    },

    // ---------- folder ops (plans/session-folders.md) ----------

    async createFolder(name: string, parentId?: string | null) {
      const f = await window.api.sessionsFolderCreate(name, parentId ?? null)
      this.folders.push(f)
      return f
    },
    async renameFolder(id: string, name: string) {
      await window.api.sessionsFolderRename(id, name)
      this.folders = await window.api.sessionsFoldersList()
    },
    /**
     * Remove a folder ('unparent' keeps sessions at the deleted folder's
     * parent; 'delete' removes contained sessions too). The main process
     * returns the ids of all removed sessions — the store filters them out
     * of `sessions` without a sessionsList refetch, and re-homes `activeId`
     * when the active session was deleted (mirroring remove()).
     */
    async removeFolder(id: string, mode: 'unparent' | 'delete') {
      const removedIds = await window.api.sessionsFolderRemove(id, mode)
      this.folders = await window.api.sessionsFoldersList()
      if (removedIds.length) {
        const gone = new Set(removedIds)
        this.sessions = this.sessions.filter((s) => !gone.has(s.id))
        if (this.activeId && gone.has(this.activeId)) this.activeId = this.sessions[0]?.id ?? null
      }
    },
    /**
     * ONE channel for all reparent/reorder ops. Optimistic store update +
     * API call; error ⇒ reload from main. The payload is sent as a PLAIN
     * object literal — reactive Proxies fail ipcRenderer.invoke's
     * structured-clone (SettingsDialog clone-failure precedent).
     */
    async moveItem(payload: MovePayload) {
      const plain: MovePayload = {
        kind: payload.kind,
        id: payload.id,
        targetFolderId: payload.targetFolderId,
        ...(payload.index !== undefined ? { index: payload.index } : {})
      }
      try {
        await window.api.sessionsMove(plain)
        this.folders = await window.api.sessionsFoldersList()
        this.sessions = await window.api.sessionsList()
      } catch {
        // Reload from main so the UI reflects the authoritative state.
        this.folders = await window.api.sessionsFoldersList()
        this.sessions = await window.api.sessionsList()
        throw new Error('Move failed')
      }
    },

    /**
     * Merge composer-input patches into a session's saved `inputs`. The id is
     * passed explicitly — a debounced flush may target a session that is no
     * longer active — and the store entry is replaced with the returned
     * object so `active.inputs` stays fresh without an extra fetch. No-ops
     * when the id matches no known session (deleted mid-debounce).
     */
    async setInputs(id: string, patch: SessionInputs) {
      if (!this.sessions.some((x) => x.id === id)) return
      // JSON round-trip: callers may pass reactive-derived snapshots (Pinia
      // proxies — e.g. copyAndApply restores g.sessionInputs straight off a
      // store message) which fail ipcRenderer.invoke's structured clone with
      // "An object could not be cloned" (same precedent as moveItem / the
      // music-sampling save). JSON also drops undefined-valued keys, which
      // matches the main-process merge semantics (absent key keeps previous).
      const plain = JSON.parse(JSON.stringify(patch)) as SessionInputs
      const s = await window.api.sessionsSetInputs(id, plain)
      const i = this.sessions.findIndex((x) => x.id === s.id)
      if (i >= 0) this.sessions[i] = s
    },
    async refreshActive() {
      if (!this.activeId) return
      const s = await window.api.sessionsGet(this.activeId)
      if (s) {
        const i = this.sessions.findIndex((x) => x.id === s.id)
        if (i >= 0) this.sessions[i] = s
        else this.sessions.unshift(s)
      }
    }
  }
})
