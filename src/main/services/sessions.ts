/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { SCHEDULER_MODEL_DEFAULT, isValidSeed, normalizeAceMusicOverrides, normalizeAceStepOverrides, normalizeYue2Overrides } from '@shared/types'
import type {
  AdetailerSettings,
  ChatMessage,
  LoraApplyMode,
  MovePayload,
  Session,
  SessionControlNet,
  SessionFolder,
  SessionInputs,
  SessionIpAdapter,
  SessionLora
} from '@shared/types'
import { dataRoot } from './data'
import { resizeDir } from './resize'

function sessionsRoot(): string {
  return join(dataRoot(), 'sessions')
}

function sessionPath(id: string): string {
  return join(sessionsRoot(), `${id}.json`)
}

/** The single folder index file beside the sessions/ dir (plans/session-folders.md). */
function foldersIndexPath(): string {
  return join(dataRoot(), 'sessions-folders.json')
}

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

export interface SessionsService {
  list: () => Session[]
  get: (id: string) => Session | null
  create: (name?: string, folderId?: string | null) => Session
  rename: (id: string, name: string) => Session
  remove: (id: string) => void
  addMessage: (id: string, msg: ChatMessage) => Session
  updateMessage: (id: string, messageId: string, patch: Partial<ChatMessage>) => Session
  removeMessage: (id: string, messageId: string) => Session
  setInputs: (id: string, patch: SessionInputs) => Session
  /** Folder ops (plans/session-folders.md) */
  foldersList: () => SessionFolder[]
  folderCreate: (name: string, parentId?: string | null) => SessionFolder
  folderRename: (id: string, name: string) => void
  /** Remove a folder. Returns the ids of all removed sessions (empty for 'unparent'). */
  folderRemove: (id: string, mode: 'unparent' | 'delete') => string[]
  /** One channel for session AND folder reparent/reorder. */
  moveItems: (payload: MovePayload) => void
}

export function createSessionsService(): SessionsService {
  mkdirSync(sessionsRoot(), { recursive: true })

  function read(id: string): Session | null {
    const p = sessionPath(id)
    if (!existsSync(p)) return null
    try {
      return JSON.parse(readFileSync(p, 'utf-8')) as Session
    } catch {
      return null
    }
  }

  function write(s: Session): void {
    s.updatedAt = Date.now()
    writeFileSync(sessionPath(s.id), JSON.stringify(s, null, 2))
  }

  function list(): Session[] {
    return readdirSync(sessionsRoot())
      .filter((f) => f.endsWith('.json'))
      .map((f) => read(f.replace(/\.json$/, '')))
      .filter((s): s is Session => s !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  function create(name?: string, folderId?: string | null): Session {
    // Validate the target folder exists (when provided). A missing folderId is
    // a hard error — the session would silently land at the wrong level.
    if (folderId !== undefined && folderId !== null && !readFolders().some((f) => f.id === folderId)) {
      throw new Error(`Folder ${folderId} not found`)
    }
    const s: Session = {
      id: newId(),
      name: name?.trim() || `Session ${list().length + 1}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      folderId: folderId ?? null,
      order: null
    }
    write(s)
    return s
  }

  function rename(id: string, name: string): Session {
    const s = read(id)
    if (!s) throw new Error(`Session ${id} not found`)
    s.name = name.trim() || s.name
    write(s)
    return s
  }

  function remove(id: string): void {
    const p = sessionPath(id)
    if (existsSync(p)) rmSync(p, { force: true })
  }

  function addMessage(id: string, msg: ChatMessage): Session {
    const s = read(id)
    if (!s) throw new Error(`Session ${id} not found`)
    s.messages.push(msg)
    write(s)
    return s
  }

  function updateMessage(id: string, messageId: string, patch: Partial<ChatMessage>): Session {
    const s = read(id)
    if (!s) throw new Error(`Session ${id} not found`)
    const msg = s.messages.find((m) => m.id === messageId)
    if (!msg) throw new Error(`Message ${messageId} not found`)
    Object.assign(msg, patch)
    write(s)
    return s
  }

  function removeMessage(id: string, messageId: string): Session {
    const s = read(id)
    if (!s) throw new Error(`Session ${id} not found`)
    const i = s.messages.findIndex((m) => m.id === messageId)
    if (i < 0) throw new Error(`Message ${messageId} not found`)
    const [removed] = s.messages.splice(i, 1)
    // Clean up the generated image file if this message had one.
    if (removed.image && existsSync(removed.image.path)) {
      rmSync(removed.image.path, { force: true })
    }
    write(s)
    return s
  }

  /**
   * Shallow-merge a composer-input patch onto the session's saved `inputs`
   * and persist. Defensive filtering keeps a stray renderer payload from
   * shaping the persisted file: only the known keys merge, and each key's
   * value must validate — a key that fails (including an explicit `null`) is
   * dropped instead of merged, so a bogus payload can never overwrite a
   * previously saved value. Merging onto the existing `inputs ?? {}` (never a
   * blank object) means a partial patch cannot erase previously saved keys.
   */
  function setInputs(id: string, patch: SessionInputs): Session {
    const s = read(id)
    if (!s) throw new Error(`Session ${id} not found`)
    const merged: SessionInputs = { ...(s.inputs ?? {}) }
    if (typeof patch.model === 'string' && patch.model !== '') merged.model = patch.model
    // family: the NEW name for diffusionType (same value). New sessions
    // persist `family` instead; when a valid family merges in the legacy
    // `diffusionType` key is dropped, so a re-picked model migrates the saved
    // file to the new shape. A patch WITHOUT family (legacy renderer) still
    // merges diffusionType for old-session compatibility.
    if (typeof patch.family === 'string' && patch.family !== '') {
      merged.family = patch.family
      delete merged.diffusionType
    } else if (typeof patch.diffusionType === 'string' && patch.diffusionType !== '') {
      merged.diffusionType = patch.diffusionType
    }
    // modelProvider: pins the diffusion VARIANT across session reloads
    // (model-collision-hardening plan §4/§6) — with duplicate basenames
    // within a family, name+diffusionType alone could silently switch
    // variants. Absent (legacy sessions) → restore falls back to the first
    // name match.
    if (typeof patch.modelProvider === 'string' && patch.modelProvider !== '')
      merged.modelProvider = patch.modelProvider
    // diffusionName: the hub.json diffusion entry `name` for the saved model
    // (e.g. comfy_org_boogu_image) — lets the entry's hub configuration (its
    // `requires` block…) be looked up precisely when a family maps to several
    // entries. Absent (legacy sessions / a pre-hubName catalog cache) → the
    // family match remains the lookup.
    if (typeof patch.diffusionName === 'string' && patch.diffusionName !== '')
      merged.diffusionName = patch.diffusionName
    if (
      patch.resolution !== null &&
      typeof patch.resolution === 'object' &&
      typeof patch.resolution.name === 'string' &&
      Number.isFinite(patch.resolution.width) &&
      Number.isFinite(patch.resolution.height)
    ) {
      merged.resolution = {
        name: patch.resolution.name,
        width: patch.resolution.width,
        height: patch.resolution.height
      }
    }
    // negativePrompt: string → trimmed; empty string CLEARS the saved value.
    if (typeof patch.negativePrompt === 'string') {
      const t = patch.negativePrompt.trim()
      if (t) merged.negativePrompt = t
      else delete merged.negativePrompt
    }
    // sampling: null CLEARS the saved override (the dialog Reset button's
    // explicit clear signal — different from the `resolution: null` = ignore
    // semantics); object → whitelist the 6 keys with per-key validation.
    // Width/height are no longer session-overridable.
    if (patch.sampling === null) {
      delete merged.sampling
    } else if (patch.sampling && typeof patch.sampling === 'object') {
      const dst = { ...(merged.sampling ?? {}) }
      const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
      const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
      // Materialized-snapshot semantics: the dialog saves the FULL effective
      // set (sampling.json defaults ⊕ settings overrides ⊕ user edits), so a
      // PRESENT key always stores — a valid value as-is, null / '' / invalid
      // as null ("auto": the CLI honors only non-empty, non-null settings
      // and omits the flag). An ABSENT key keeps the previous value so
      // partial patches (e.g. the mask-save strength bump) still merge.
      const n = num(patch.sampling.steps)
      if (n !== undefined && n > 0) dst.steps = n
      else if (patch.sampling.steps !== undefined) dst.steps = null
      const c = num(patch.sampling.cfg)
      if (c !== undefined) dst.cfg = c
      else if (patch.sampling.cfg !== undefined) dst.cfg = null
      const s = num(patch.sampling.strength)
      if (s !== undefined) dst.strength = s
      else if (patch.sampling.strength !== undefined) dst.strength = null
      const sm = str(patch.sampling.sampler)
      if (sm) dst.sampler = sm
      else if (patch.sampling.sampler !== undefined) dst.sampler = null
      const sc = patch.sampling.scheduler
      // Normalize "no scheduler" to the sentinel — stored value is always a
      // string, so downstream checks never need a null branch.
      if (sc === null) dst.scheduler = SCHEDULER_MODEL_DEFAULT
      else {
        const v = str(sc)
        if (v) dst.scheduler = v
      }
      const fs = patch.sampling.flow_shift
      // Flow shift: '' / null store an explicit "none" (overwrites a previous
      // number); a finite number (incl 0) stores as-is; a numeric string is
      // normalized to a number; undefined drops the key (inherit).
      if (fs === null || (typeof fs === 'string' && !fs.trim())) dst.flow_shift = ''
      else if (typeof fs === 'number' && Number.isFinite(fs)) dst.flow_shift = fs
      else if (typeof fs === 'string' && Number.isFinite(Number(fs.trim()))) dst.flow_shift = Number(fs.trim())
      // Video-era / high-noise fields: the same materialized semantics — a
      // present key stores a valid value or null ("auto"); absent keeps.
      const hs = num(patch.sampling.high_steps)
      if (hs !== undefined && hs > 0) dst.high_steps = hs
      else if (patch.sampling.high_steps !== undefined) dst.high_steps = null
      const hc = num(patch.sampling.high_cfg)
      if (hc !== undefined && hc >= 0) dst.high_cfg = hc
      else if (patch.sampling.high_cfg !== undefined) dst.high_cfg = null
      const hsam = str(patch.sampling.high_sampler)
      if (hsam) dst.high_sampler = hsam
      else if (patch.sampling.high_sampler !== undefined) dst.high_sampler = null
      const fr = num(patch.sampling.frames)
      if (fr !== undefined && fr > 0) dst.frames = fr
      else if (patch.sampling.frames !== undefined) dst.frames = null
      const fps = num(patch.sampling.frame_rate)
      if (fps !== undefined && fps > 0) dst.frame_rate = fps
      else if (patch.sampling.frame_rate !== undefined) dst.frame_rate = null
      const uf = num(patch.sampling.upscale_factor)
      if (uf !== undefined && uf > 0) dst.upscale_factor = uf
      else if (patch.sampling.upscale_factor !== undefined) dst.upscale_factor = null
      const tcs = num(patch.sampling.vsr_temporal_chunk_size)
      if (tcs !== undefined && tcs > 0) dst.vsr_temporal_chunk_size = tcs
      else if (patch.sampling.vsr_temporal_chunk_size !== undefined) dst.vsr_temporal_chunk_size = null
      const sd = patch.sampling.seed
      // Seed: a finite integer in [0, SEED_MAX] stores as a fixed seed
      // (floored); null / undefined / anything else drops the key — absent =
      // random every run. Strict: invalid values are deleted, never clamped
      // (the dialog-side clamp is UX friendliness only).
      if (isValidSeed(sd)) dst.seed = Math.floor(sd)
      else delete dst.seed
      // Checkbox normalization (defensive — the payload crosses IPC as
      // untyped JSON): a PRESENT value always stores a definite boolean
      // ('checked'/'true' → true, everything else → false); absent deletes
      // the key (inherit).
      const up = patch.sampling.upscale as unknown
      if (up === undefined) delete dst.upscale
      else dst.upscale = up === true || up === 'checked' || up === 'true'
      // Number-or-null semantics: a finite number ≥ 0 stores as-is (0 ≡
      // "reuse --steps"); null / '' (empty string ≡ null) / any other
      // non-number stores null (⇒ --hires-steps omitted); absent deletes the
      // key (inherit). The dialog sends the full draft on every save, so a
      // saved session pins the draft's values (clear the input ⇒ null ⇒ no
      // --hires-steps; Reset clears the whole override).
      const usRaw = patch.sampling.upscaler_steps as unknown
      if (usRaw === undefined) delete dst.upscaler_steps
      else if (typeof usRaw === 'number' && Number.isFinite(usRaw) && usRaw >= 0) dst.upscaler_steps = usRaw
      else dst.upscaler_steps = null
      // Model args: a non-empty trimmed string stores as-is; '' / null →
      // explicit "none" (overwrites a prior value); undefined drops the key
      // (inherit). The dialog sends the full draft on every save, so a saved
      // session pins the draft's value (clear the input ⇒ null ⇒ no
      // --model-args; Reset clears the whole override).
      const maRaw = patch.sampling.modelArgs as unknown
      if (maRaw === undefined) delete dst.modelArgs
      else if (typeof maRaw === 'string' && maRaw.trim() !== '') dst.modelArgs = maRaw.trim()
      else dst.modelArgs = null
      // Universal args: a non-empty trimmed string stores as-is; '' / null →
      // explicit "none" (overwrites a prior value); undefined drops the key
      // (inherit). Same materialized-snapshot semantics as modelArgs.
      const argsRaw = patch.sampling.args as unknown
      if (argsRaw === undefined) delete dst.args
      else if (typeof argsRaw === 'string' && argsRaw.trim() !== '') dst.args = argsRaw.trim()
      else dst.args = null
      if (Object.keys(dst).length) merged.sampling = dst
    }
    // lora: null CLEARS the saved config (the dialog Reset button's explicit
    // clear signal); object → validate. The mode must be one of the four
    // LoraApplyMode literals and the dir (when present) a non-empty string —
    // anything else drops the whole patch so a bogus renderer payload can
    // never poison the session file (same defensive philosophy as `sampling`).
    // Note the branch REPLACES merged.lora wholesale (never merges onto the
    // old object) so clearing `dir` is a plain `{ mode }` save.
    if (patch.lora === null) {
      delete merged.lora
    } else if (patch.lora && typeof patch.lora === 'object') {
      const m = patch.lora.mode
      const modes: LoraApplyMode[] = ['off', 'auto', 'immediately', 'at_runtime']
      if (modes.includes(m)) {
        const dst: SessionLora = { mode: m }
        if (typeof patch.lora.dir === 'string' && patch.lora.dir.trim() !== '') {
          dst.dir = patch.lora.dir.trim()
        }
        merged.lora = dst
      }
    }
    // adetailer: null CLEARS the saved settings (the dialog's explicit clear
    // signal); object → store. The dialog always emits the FULL draft (it
    // restores the saved value on open), so replace merged.adetailer wholesale
    // rather than merging — a bogus payload can never poison the session file
    // (same defensive philosophy as `lora`).
    if (patch.adetailer === null) {
      delete merged.adetailer
    } else if (patch.adetailer && typeof patch.adetailer === 'object') {
      merged.adetailer = patch.adetailer as AdetailerSettings
    }
    // ipAdapter: null CLEARS the saved settings; object → store.
    if (patch.ipAdapter === null) {
      delete merged.ipAdapter
    } else if (patch.ipAdapter && typeof patch.ipAdapter === 'object') {
      merged.ipAdapter = patch.ipAdapter as SessionIpAdapter
    }
    // controlNet: null CLEARS the saved settings; object → store.
    if (patch.controlNet === null) {
      delete merged.controlNet
    } else if (patch.controlNet && typeof patch.controlNet === 'object') {
      merged.controlNet = patch.controlNet as SessionControlNet
    }
    // Music composer fields (plans/audio-cpp-text-to-music.md Phase 7 +
    // plans/ace-music-sampling-support.md Phase 5):
    // - musicLyrics: non-empty trimmed string stores; '' / whitespace CLEARS.
    // - musicDuration: finite number > 0 stores AS-IS (no floor — ACE Music
    //   durations are floats in [0.08, 600]; the ACE-Step BUILDER floors its
    //   own emission, so storage stays family-agnostic); -1 (the ACE-Step auto
    //   sentinel) or '' / null / invalid CLEARS (absent ⇒ auto anyway).
    // - musicSeed: finite integer in [0, SEED_MAX] stores (floored); null /
    //   invalid CLEARS (absent ⇒ random every run, the sampling-seed rule).
    if (typeof patch.musicLyrics === 'string') {
      const t = patch.musicLyrics.trim()
      if (t) merged.musicLyrics = t
      else delete merged.musicLyrics
    }
    // musicPrompt (plans/session-input-persistence.md Amendment §A) — the
    // ACE-Step / ACE Music --text prompt / yue2 style prompt; musicLyrics'
    // clear semantics (non-empty trimmed stores, ''/whitespace CLEARS).
    if (typeof patch.musicPrompt === 'string') {
      const t = patch.musicPrompt.trim()
      if (t) merged.musicPrompt = t
      else delete merged.musicPrompt
    }
    if (patch.musicDuration !== undefined) {
      if (typeof patch.musicDuration === 'number' && Number.isFinite(patch.musicDuration) && patch.musicDuration > 0) {
        merged.musicDuration = patch.musicDuration
      } else {
        delete merged.musicDuration
      }
    }
    if (patch.musicSeed !== undefined) {
      if (isValidSeed(patch.musicSeed)) merged.musicSeed = Math.floor(patch.musicSeed)
      else delete merged.musicSeed
    }
    // Music sampling keys (plans/ace-step-sampling-support.md Phase 5 +
    // plans/ace-music-sampling-support.md Phase 5):
    // - musicSampling: null CLEARS; object → normalizeAceStepOverrides (strict
    //   whitelist — valid values stored as-is, present-but-empty/invalid →
    //   null, absent keys keep previous; the image sampling pattern).
    // - musicAceMusicSampling: the ACE Music sibling slot, same shape via
    //   normalizeAceMusicOverrides. A family change in the patch CLEARS the
    //   other family's slot so a stale snapshot never feeds the wrong send
    //   (Risk #6 mitigation).
    // - musicAudioInput / musicAudioReference: non-empty existing-path string
    //   stores; empty CLEARS (musicLyrics' clear semantics).
    // - musicLora: { path } object stores the path VERBATIM (no save-time
    //   existence check — staleness is handled at resolve time in the audio
    //   handler); null CLEARS. musicLoraScale: finite number or null.
    // Yue2 (plans/yue2-support.md Phase 5): the THIRD snapshot slot
    // musicYue2Sampling — a family change clears BOTH ACE slots; writing the
    // yue2 slot leaves the ACE slots to the handler's three-way clear. The
    // yue2 composer fields (abc / semantic prefix / nar noise / artifacts dir)
    // store verbatim with musicLyrics' clear semantics.
    if (patch.family === 'ace_music') {
      if (patch.musicSampling !== undefined) delete merged.musicSampling
      if (patch.musicYue2Sampling !== undefined) delete merged.musicYue2Sampling
    } else if (patch.family === 'yue2') {
      if (patch.musicSampling !== undefined) delete merged.musicSampling
      if (patch.musicAceMusicSampling !== undefined) delete merged.musicAceMusicSampling
    } else if (patch.family === 'ace_step_1_5' && patch.model !== undefined) {
      if (patch.musicAceMusicSampling !== undefined) delete merged.musicAceMusicSampling
      if (patch.musicYue2Sampling !== undefined) delete merged.musicYue2Sampling
    }
    if (patch.musicSampling === null) {
      delete merged.musicSampling
    } else if (patch.musicSampling && typeof patch.musicSampling === 'object') {
      merged.musicSampling = normalizeAceStepOverrides(patch.musicSampling, merged.musicSampling)
    }
    if (patch.musicAceMusicSampling === null) {
      delete merged.musicAceMusicSampling
    } else if (patch.musicAceMusicSampling && typeof patch.musicAceMusicSampling === 'object') {
      merged.musicAceMusicSampling = normalizeAceMusicOverrides(patch.musicAceMusicSampling, merged.musicAceMusicSampling)
    }
    if (patch.musicYue2Sampling === null) {
      delete merged.musicYue2Sampling
    } else if (patch.musicYue2Sampling && typeof patch.musicYue2Sampling === 'object') {
      merged.musicYue2Sampling = normalizeYue2Overrides(patch.musicYue2Sampling, merged.musicYue2Sampling)
    }
    for (const key of ['abcText', 'abcFilePath', 'semanticPrefixText', 'semanticPrefixFilePath', 'narNoiseFilePath', 'artifactsDir'] as const) {
      const v = patch[key]
      if (typeof v !== 'string') continue
      const t = v.trim()
      if (t) merged[key] = t
      else delete merged[key]
    }
    if (typeof patch.musicAudioInput === 'string') {
      const t = patch.musicAudioInput.trim()
      if (t && existsSync(t)) merged.musicAudioInput = t
      else delete merged.musicAudioInput
    }
    if (typeof patch.musicAudioReference === 'string') {
      const t = patch.musicAudioReference.trim()
      if (t && existsSync(t)) merged.musicAudioReference = t
      else delete merged.musicAudioReference
    }
    if (patch.musicLora === null) {
      delete merged.musicLora
    } else if (patch.musicLora && typeof patch.musicLora === 'object') {
      const dst: { path?: string } = {}
      if (typeof patch.musicLora.path === 'string' && patch.musicLora.path.trim()) dst.path = patch.musicLora.path.trim()
      merged.musicLora = dst
    }
    if (patch.musicLoraScale !== undefined) {
      if (typeof patch.musicLoraScale === 'number' && Number.isFinite(patch.musicLoraScale)) merged.musicLoraScale = patch.musicLoraScale
      else delete merged.musicLoraScale
    }
    s.inputs = merged
    write(s)
    return s
  }

  // ---------- folder index (plans/session-folders.md) ----------

  /** Read the folder index. Missing/corrupt file ⇒ [] (defensive, like read()). */
  function readFolders(): SessionFolder[] {
    const p = foldersIndexPath()
    if (!existsSync(p)) return []
    try {
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as { folders?: SessionFolder[] }
      return Array.isArray(raw.folders) ? raw.folders : []
    } catch {
      return []
    }
  }

  /** Whole-array rewrite of the folder index (project's simple JSON style). */
  function writeFolders(folders: SessionFolder[]): void {
    writeFileSync(foldersIndexPath(), JSON.stringify({ folders }, null, 2))
  }

  function foldersList(): SessionFolder[] {
    return readFolders()
  }

  /** Normalize a folder name: trimmed, non-empty (capped); slashes allowed (display-only). */
  function cleanFolderName(name: string): string {
    return name.trim().slice(0, 120)
  }

  function folderCreate(name: string, parentId?: string | null): SessionFolder {
    const trimmed = cleanFolderName(name)
    if (!trimmed) throw new Error('Folder name is empty')
    if (parentId !== undefined && parentId !== null && !readFolders().some((f) => f.id === parentId)) {
      throw new Error(`Folder ${parentId} not found`)
    }
    const folder: SessionFolder = {
      id: newId(),
      name: trimmed,
      parentId: parentId ?? null,
      order: null,
      createdAt: Date.now()
    }
    writeFolders([...readFolders(), folder])
    return folder
  }

  /** Rename a folder; empty name keeps the old one (mirrors rename() semantics). */
  function folderRename(id: string, name: string): void {
    const folders = readFolders()
    const folder = folders.find((f) => f.id === id)
    if (!folder) throw new Error(`Folder ${id} not found`)
    const trimmed = cleanFolderName(name)
    if (trimmed) folder.name = trimmed
    writeFolders(folders)
  }

  /**
   * Collect every descendant folder id of `folderId` (exclusive of the folder
   * itself). Used by the cycle guard and the recursive delete.
   */
  function descendantFolderIds(folders: SessionFolder[], folderId: string): string[] {
    const out: string[] = []
    const stack = [folderId]
    while (stack.length) {
      const cur = stack.pop() as string
      for (const f of folders) {
        if (f.parentId === cur && !out.includes(f.id)) {
          out.push(f.id)
          stack.push(f.id)
        }
      }
    }
    return out
  }

  /**
   * Remove a folder. Returns the ids of all removed sessions (empty for
   * 'unparent' mode) so the store can drop exactly those entries without a
   * sessionsList refetch.
   *
   * - 'unparent': contained folders + sessions get folderId = the deleted
   *   folder's parentId AND order = null (their old order values were relative
   *   to the deleted folder's sibling set and would collide with the target
   *   level's existing orders — nulling them makes them fall back to the
   *   updatedAt/createdAt sort at the new level); then the folder is removed.
   * - 'delete': recursively remove contained folders and sessions, cleaning up
   *   each session's referenced media (message.image paths, data/output/<id>/,
   *   and data/media/resize/ attachments referenced by the session).
   *
   * The BUSY-session guard lives in the ipc.ts handler (activeGens is module
   * state there, not part of this service).
   */
  function folderRemove(id: string, mode: 'unparent' | 'delete'): string[] {
    const folders = readFolders()
    const folder = folders.find((f) => f.id === id)
    if (!folder) throw new Error(`Folder ${id} not found`)
    const all = list()
    if (mode === 'unparent') {
      const parentId = folder.parentId
      // Re-home contained folders + sessions to the deleted folder's parent,
      // resetting their manual order (see doc comment above).
      const kept = folders
        .filter((f) => f.id !== id)
        .map((f) => {
          if (f.parentId === id) {
            return { ...f, parentId, order: null }
          }
          return f
        })
      writeFolders(kept)
      for (const s of all) {
        if (s.folderId === id) {
          s.folderId = parentId
          s.order = null
          write(s)
        }
      }
      return []
    }
    // delete mode
    const folderIds = new Set([id, ...descendantFolderIds(folders, id)])
    const removedSessions = all.filter((s) => s.folderId != null && folderIds.has(s.folderId))
    writeFolders(folders.filter((f) => !folderIds.has(f.id)))
    for (const s of removedSessions) {
      removeSessionWithMedia(s)
    }
    return removedSessions.map((s) => s.id)
  }

  /**
   * Delete a session JSON + every artifact it references: each message's
   * image.path (when it exists), the data/output/<sessionId>/ directory, and
   * any user-attached input media under data/media/resize/ that the session
   * references (ONLY paths under that dir and referenced by THIS session —
   * never a blanket dir wipe; files may be shared by reference).
   */
  function removeSessionWithMedia(s: Session): void {
    // 1. Generated image/video paths referenced by messages.
    for (const m of s.messages) {
      if (m.image && existsSync(m.image.path)) rmSync(m.image.path, { force: true })
    }
    // 2. The session's output directory (generated images, videos, music
    //    wavs, upscale results — everything the pipeline wrote for this run).
    const outDir = join(dataRoot(), 'output', s.id)
    if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
    // 3. User-attached input media under data/media/resize/ — only files the
    //    session actually references. Message path fields that live under the
    //    resize dir are collected and removed individually.
    const resizeRoot = resolve(resizeDir())
    const refPaths = new Set<string>()
    for (const m of s.messages) {
      const candidates: Array<string | undefined> = [
        ...(m.refs ?? []),
        m.audioPath,
        ...(m.audioReferencePaths ?? []),
        m.controlVideoPath,
        m.endImagePath,
        ...(m.videoReferencePaths ?? []),
        m.videoInputPath,
        m.abcPath,
        m.semanticPath
      ]
      for (const p of candidates) {
        if (typeof p === 'string' && p) refPaths.add(p)
      }
    }
    for (const p of refPaths) {
      const rp = resolve(p)
      if (rp.startsWith(resizeRoot + sep) && existsSync(rp)) rmSync(rp, { force: true })
    }
    // 4. The session JSON itself.
    remove(s.id)
  }

  /**
   * Compact a sibling level's manual order values so they stay contiguous
   * integers 0..n-1 (null-order siblings keep falling back to the default
   * sort — only numeric orders are shifted). Called after a reparent so two
   * siblings never share an order value.
   */
  function compactOrders<T extends { order?: number | null }>(items: T[]): void {
    const withOrder = items.filter((i) => typeof i.order === 'number' && Number.isFinite(i.order))
    withOrder.sort((a, b) => (a.order as number) - (b.order as number))
    withOrder.forEach((i, idx) => {
      i.order = idx
    })
  }

  /**
   * Place `item` at position `index` among `siblings` (already sorted by
   * order, item excluded), assigning an explicit order value; absent/invalid
   * index ⇒ append at max+1. The caller compacts the level afterwards.
   */
  function placeAt<T extends { order?: number | null }>(item: T, index: number | undefined, siblings: T[]): void {
    const numericOrders = siblings
      .map((s) => (typeof s.order === 'number' && Number.isFinite(s.order) ? s.order : null))
      .filter((o): o is number => o !== null)
    if (typeof index === 'number' && Number.isFinite(index) && index >= 0) {
      const idx = Math.min(Math.floor(index), siblings.length)
      if (idx >= siblings.length) {
        item.order = numericOrders.length ? Math.max(...numericOrders) + 1 : 0
      } else {
        // Shift the sibling at idx up by one, then insert here.
        const cur = siblings[idx].order
        siblings[idx].order = (typeof cur === 'number' && Number.isFinite(cur) ? cur : idx) + 1
        item.order = idx
      }
    } else {
      item.order = numericOrders.length ? Math.max(...numericOrders) + 1 : 0
    }
  }

  /**
   * ONE channel for all reparent/reorder operations.
   *
   * - Session move: set folderId + order = index (when provided; else append
   *   with order = max+1).
   * - Folder move: cycle guard (reject self/descendant targets), then
   *   reparent + reorder.
   * - The target folder must exist; invalid target ⇒ error.
   * - Descendant index shift: siblings at/after the insertion index shift up
   *   by 1; the old level's gap is compacted — manual order values stay
   *   contiguous integers.
   *
   * NOTE: every write() stamps updatedAt = Date.now(), so shifted siblings'
   * updatedAt bumps too — harmless for ordering (they sort by manual order).
   */
  function moveItems(payload: MovePayload): void {
    const folders = readFolders()
    const targetId = payload.targetFolderId
    if (targetId !== null && !folders.some((f) => f.id === targetId)) {
      throw new Error(`Folder ${targetId} not found`)
    }
    if (payload.kind === 'folder') {
      const folder = folders.find((f) => f.id === payload.id)
      if (!folder) throw new Error(`Folder ${payload.id} not found`)
      // Cycle guard: the target must not be the folder itself or any descendant.
      if (targetId === folder.id || descendantFolderIds(folders, folder.id).includes(targetId as string)) {
        throw new Error('Cannot move a folder into itself or its own descendant')
      }
      const oldParent = folder.parentId
      folder.parentId = targetId
      // Target-level index placement (manual-order folders only).
      const targetSiblings = folders
        .filter((f) => f.parentId === targetId && f.id !== folder.id)
        .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER))
      placeAt(folder, payload.index, targetSiblings)
      compactOrders(folders.filter((f) => f.parentId === targetId))
      if (oldParent !== targetId) compactOrders(folders.filter((f) => f.parentId === oldParent))
      writeFolders(folders)
      return
    }
    // session move
    const all = list()
    const s = all.find((x) => x.id === payload.id)
    if (!s) throw new Error(`Session ${payload.id} not found`)
    const oldFolder = s.folderId ?? null
    s.folderId = targetId
    const targetSiblings = all
      .filter((x) => (x.folderId ?? null) === targetId && x.id !== s.id)
      .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER))
    placeAt(s, payload.index, targetSiblings)
    compactOrders(all.filter((x) => (x.folderId ?? null) === targetId))
    if (oldFolder !== targetId) compactOrders(all.filter((x) => (x.folderId ?? null) === oldFolder))
    // Persist every session whose folderId/order may have changed: the moved
    // one, plus every sibling at the target and old levels (compaction may
    // have shifted their order).
    const touched = all.filter((x) => (x.folderId ?? null) === targetId || (x.folderId ?? null) === oldFolder || x.id === s.id)
    for (const x of touched) write(x)
  }

  return {
    list,
    get: read,
    create,
    rename,
    remove,
    addMessage,
    updateMessage,
    removeMessage,
    setInputs,
    foldersList,
    folderCreate,
    folderRename,
    folderRemove,
    moveItems
  }
}
