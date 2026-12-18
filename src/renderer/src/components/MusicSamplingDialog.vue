<!--
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  ACE_MUSIC_FALLBACK,
  ACE_MUSIC_SAMPLING_KEY_MAP,
  ACE_STEP_FALLBACK,
  ACE_STEP_ROUTE_ELIGIBILITY,
  ACE_STEP_SAMPLING_KEY_MAP,
  SEED_MAX,
  YUE2_FALLBACK,
  YUE2_SAMPLING_KEY_MAP,
  isValidSeed,
  normalizeAceMusicOverrides,
  normalizeAceStepOverrides,
  normalizeYue2Overrides
} from '@shared/types'
import type { AceMusicSamplingValues, AceStepSamplingValues, Yue2SamplingValues } from '@shared/types'
import { useAppStore } from '../stores/app'
import { useSessionsStore } from '../stores/sessions'
import { toast } from '../toast'

/**
 * Music sampling dialog (plans/ace-step-sampling-support.md Phase 6) — the
 * music counterpart of SessionSamplingDialog, descriptor-driven off the
 * `ace_step_1_5` sampling.json entry + the shared ACE_STEP_ROUTE_ELIGIBILITY /
 * ACE_STEP_SAMPLING_KEY_MAP tables. Route-conditional rows are HIDDEN (not
 * disabled) per the route-eligibility map; Save writes a MATERIALIZED snapshot
 * (sampling.json defaults ⊕ user edits, route-ineligible keys stripped,
 * normalized) into session.inputs.musicSampling. Duration and seed write
 * DIRECTLY to musicDuration / musicSeed and are never folded into the
 * snapshot (D1/D7).
 */
const props = defineProps<{ sessionName: string; family?: 'ace_music' | 'ace_step_1_5' | 'yue2' }>()
const emit = defineEmits<{
  save: [snapshot: AceStepSamplingValues | AceMusicSamplingValues | Yue2SamplingValues | null]
  /** direct-writes for the composer-owned fields (D1/D7 single storage) */
  seed: [seed: number | null]
  duration: [duration: number | null]
  /** music-local LoRA pick (D6 — musicLora.path + musicLoraScale single storage;
   *  SUPPRESSED for ace_music — D4) */
  lora: [pick: { path: string; scale: number | null }]
  /** yue2 top-level request fields (moved from composer) */
  yue2Fields: [fields: { semanticPrefixText: string; semanticPrefixFilePath: string; narNoiseFilePath: string; artifactsDir: string }]
  close: []
}>()

const appStore = useAppStore()
const sessionsStore = useSessionsStore()

// The sampling.json descriptor key for the ACE-Step music family is
// 'ace_step_1_5' (the hub model_families NAME); the catalog/session family
// constant is 'ace_step1_5' (no underscore) — both spellings exist app-side,
// so the entry lookup accepts either (see the entry computed below).
const FAMILY = 'ace_step_1_5'
const FAMILY_ALT = 'ace_step1_5'

/** Family discriminators: the prop wins; without it, the session's persisted
 *  family decides (the composer sets inputs.family on model selection). */
const isAceMusic = computed(
  () => props.family === 'ace_music' || (props.family == null && sessionsStore.active?.inputs?.family === 'ace_music')
)
const isYue2 = computed(
  () => props.family === 'yue2' || (props.family == null && sessionsStore.active?.inputs?.family === 'yue2')
)

/** Descriptor entries for the active family (untyped JSON passthrough). Falls
 *  back to the literal 'ace_step1_5' key when the active sampling config uses
 *  the hub family's 'ace_step_1_5' spelling — both spellings exist app-side
 *  (sampling.json descriptor key vs hub model_families name). */
const entry = computed<Record<string, Record<string, any>> | null>(() => {
  const cfg = appStore.configs?.sampling as unknown as Record<string, Record<string, any>> | undefined
  if (isYue2.value) return cfg?.['yue2'] ?? null
  if (isAceMusic.value) return cfg?.['ace_music'] ?? null
  return cfg?.[FAMILY] ?? cfg?.[FAMILY_ALT] ?? null
})

/** Descriptor row visibility: `show` gates the row (the image dialog's
 *  convention). A missing descriptor ⇒ hidden. */
const show = (jsonKey: string): boolean => entry.value?.[jsonKey]?.show ?? false

/** Route-eligibility for a FIELD key (the shared D3a table — the SAME map
 *  buildAudioArgs gates emission with, so visibility and emission can never
 *  drift). Virtual channel keys are NOT fields; rows never gate on them. */
function fieldEligible(field: string, route: string): boolean {
  const list = ACE_STEP_ROUTE_ELIGIBILITY[field]
  if (!list) return false
  return list === 'all' || list.includes(route)
}

// ---------- route ----------
const route = ref('text2music')
const taskChoices = computed(() => entry.value?.audio_task?.choices ?? [])

/** Map a task CHOICE name to the CLI route spelling (mirrors the main-side
 *  aceStepRouteFor map — text_to_music→text2music, cover_no_fsq→cover-nofsq). */
function routeFor(task: string | null | undefined): string {
  if (typeof task === 'string' && task.trim()) {
    const t = task.trim()
    if (t === 'text_to_music') return 'text2music'
    if (t === 'cover_no_fsq') return 'cover-nofsq'
    return t
  }
  return 'text2music'
}

// ---------- draft ----------
// One draft holds EITHER shape; onMounted seeds it from the family's own key
// map + fallback + persisted snapshot, and save() branches on isAceMusic, so
// only the matching half of the fields is ever read/written.
const draft = reactive<AceStepSamplingValues & AceMusicSamplingValues & Yue2SamplingValues>({ ...ACE_STEP_FALLBACK })
const showAdvanced = ref(false)

// Seed row — LIVE-synced with the composer's seed controls (both views share
// the single persisted session.inputs.musicSeed storage: valid integer =
// fixed, absent/null = random). The refs mirror that state, so a change made
// in EITHER place shows up in the other the moment it happens; emits only
// write the shared value (never a divergent copy). The same live sync applies
// to the Duration row (session.inputs.musicDuration: positive = fixed,
// absent/null = auto) — one `syncing` guard covers both rows.
const seedMode = ref<'random' | 'fixed'>('random')
const seedInput = ref<number | null>(null)
let lastFixed: number | null = null
let syncing = false
/** Last seed value emitted toward the composer (echo guard — the composer's
 *  setInputs write-back must not re-sync the dialog with its own echo). */
let lastEmittedSeed: number | null | undefined
/** Last duration value emitted toward the composer (same echo guard). */
let lastEmittedDuration: number | null | undefined
function randomSeed(): number {
  return Math.floor(Math.random() * 0x80000000)
}
/** Push the persisted seed + duration state into the dialog's mirror refs.
 *  Guarded by `syncing` so the programmatic writes never re-trigger the
 *  seedMode / seedInput / durationInput watchers (which would clobber the
 *  synced values or emit echoes back at the composer). */
function syncSeed(): void {
  const stored = sessionsStore.active?.inputs?.musicSeed
  const storedDur = sessionsStore.active?.inputs?.musicDuration
  syncing = true
  if (isValidSeed(stored)) {
    seedInput.value = stored
    seedMode.value = 'fixed'
    lastFixed = stored
  } else {
    seedInput.value = null
    seedMode.value = 'random'
  }
  durationInput.value = typeof storedDur === 'number' && storedDur > 0 ? storedDur : null
  syncing = false
  lastEmittedSeed = stored
  lastEmittedDuration = durationInput.value
}
/** Emit the current dialog state toward the composer (shared storage write),
 *  recording it in the echo guard so the store write-back watcher skips it.
 *  Invalid intermediate input values are ignored (Save's clamp/normalize
 *  stays authoritative); the composer's persistInputs debounce coalesces
 *  the writes. */
function emitSeed(value: number | null): void {
  if (!isValidSeed(value)) return
  lastEmittedSeed = value
  emit('seed', value)
}
watch(seedMode, (mode, prevMode) => {
  if (syncing) return
  if (mode === 'fixed') {
    // Restoring the remembered value matters: a fixed → random → fixed
    // round-trip must NOT mint a fresh seed. Only a first-time switch with
    // nothing remembered generates one (rerollable via the dice button or
    // editable in the input).
    seedInput.value = lastFixed ?? randomSeed()
    emitSeed(seedInput.value)
  } else {
    if (prevMode === 'fixed' && isValidSeed(seedInput.value)) lastFixed = seedInput.value
    seedInput.value = null
    // Switching to random clears the persisted seed (shared storage:
    // absent = random) — emit null directly; onMusicSeed(null) mirrors it.
    lastEmittedSeed = null
    emit('seed', null)
  }
})
watch(
  seedInput,
  (v) => {
    if (syncing) return
    // Live mirror of the numeric input into the shared persisted value, so
    // the composer's fixed-seed field updates while the dialog is open.
    // Emit only in fixed mode (random keeps the persisted value absent).
    // The composer's onMusicSeed mirror skips ref writes when its own refs
    // already show this value, so no echo loop forms.
    if (seedMode.value === 'fixed' && isValidSeed(v)) emitSeed(v)
  }
)
// Re-sync whenever the session's persisted seed or duration changes from
// OUTSIDE this dialog (the composer's seed row / reroll dice / duration input)
// — the two views stay in lockstep without waiting for a Save. The echo guard
// skips the write-back of our own emits (which already updated the refs).
watch(
  [() => sessionsStore.active?.inputs?.musicSeed, () => sessionsStore.active?.inputs?.musicDuration],
  () => {
    if (syncing) return
    const storedDur = sessionsStore.active?.inputs?.musicDuration
    const normalizedDur = typeof storedDur === 'number' && storedDur > 0 ? storedDur : null
    if (sessionsStore.active?.inputs?.musicSeed === lastEmittedSeed && normalizedDur === lastEmittedDuration) return
    syncSeed()
  }
)
watch(
  () => sessionsStore.activeId,
  () => {
    syncSeed()
  }
)

// Duration row (text2music ONLY — D7; writes DIRECTLY to musicDuration).
// Live-mirrored with the composer's duration input through the shared
// session.inputs.musicDuration storage (same pattern as the seed row above).
const durationInput = ref<number | null>(null)
// Family-aware visibility: always visible for ace_music (an ACE Music snapshot
// has no `task`, so the route gate would silently vanish the row); route-gated
// for ACE-Step (text2music only — D7).
// Yue2 has NO duration CLI flag — the row hides for that family (C1b /
// Phase 6 "no duration control").
const durationVisible = computed(() => (isYue2.value ? false : isAceMusic.value ? true : routeFor(draft.task) === 'text2music'))
/** Emit the current duration toward the composer (shared storage write),
 *  recording it in the echo guard so the composer's watcher skips its own
 *  write-back. Invalid intermediate values are ignored (Save's clamp stays
 *  authoritative); the composer's persistInputs debounce coalesces writes. */
function emitDuration(value: number | null): void {
  if (!(typeof value === 'number' && value > 0)) return
  lastEmittedDuration = value
  emit('duration', value)
}
watch(durationInput, (v) => {
  if (syncing) return
  // Live mirror of the numeric input into the shared persisted value, so the
  // composer's duration field updates while the dialog is open.
  // The ACE-Step builder floors its own emission; ace_music durations are
  // fractional (0.08–600). This watch is ONE of THREE floor sites (the two
  // save() emits below are the others) — all family-aware.
  if (typeof v === 'number' && v > 0) emitDuration(isAceMusic.value ? v : Math.floor(v))
})

// LoRA (music-local single-adapter pick, D6 — NOT the image inputs.lora dir).
const loraPath = ref('')
const loraScale = ref<number | null>(null)

/** Choices for a descriptor key (dropdown rows). */
function choices(jsonKey: string): { name: string; label: string }[] {
  return entry.value?.[jsonKey]?.choices ?? []
}

/** Row visibility for a mapped FIELD key: descriptor `show` AND route-eligible
 *  (ineligible rows are HIDDEN so the dialog never shows a control the route
 *  ignores — D3). */
function rowVisible(jsonKey: string, field: string): boolean {
  return show(jsonKey) && fieldEligible(field, routeFor(draft.task))
}

/** show() with a permissive default: when the descriptor entry is MISSING
 *  entirely (config override / cache drift), rows still render so the dialog
 *  never silently collapses to an empty shell. A present descriptor still
 *  gates on its own `show` flag. */
const showOr = (jsonKey: string, fallback: boolean): boolean => (entry.value ? show(jsonKey) : fallback)

// ---------- pickers (existing preload pickers — no new IPC) ----------
async function pickLoraFile(): Promise<void> {
  const picked = await window.api.pickMedia([
    { name: 'Safetensors adapters', extensions: ['safetensors'] }
  ])
  if (picked.length) loraPath.value = picked[0]
}
async function pickLoraDir(): Promise<void> {
  const picked = await window.api.pickDirectory()
  if (picked) loraPath.value = picked
}
function clearLora(): void {
  loraPath.value = ''
}
// Yue2 AR/NAR LoRA adapters — SNAPSHOT fields (arLora / narLora ride the
// Yue2SamplingValues snapshot via YUE2_SAMPLING_KEY_MAP), NOT the ACE-Step
// musicLora direct-write path.
async function pickArLoraFile(): Promise<void> {
  const picked = await window.api.pickMedia([
    { name: 'Safetensors adapters', extensions: ['safetensors'] }
  ])
  if (picked.length) draft.arLora = picked[0]
}
async function pickNarLoraFile(): Promise<void> {
  const picked = await window.api.pickMedia([
    { name: 'Safetensors adapters', extensions: ['safetensors'] }
  ])
  if (picked.length) draft.narLora = picked[0]
}

// ---------- yue2 top-level request fields (moved from composer) ----------
const semanticPrefixText = ref('')
const semanticPrefixFilePath = ref('')
const narNoiseFilePath = ref('')
const artifactsDir = ref('')

function mediaBaseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

async function pickSemanticPrefixFile(): Promise<void> {
  const picked = await window.api.pickMedia([{ name: 'JSON', extensions: ['json'] }])
  if (picked.length) {
    semanticPrefixFilePath.value = picked[0]
    semanticPrefixText.value = ''
  }
}
function clearSemanticPrefixFile(): void {
  semanticPrefixFilePath.value = ''
}
function onSemanticPrefixTextInput(): void {
  semanticPrefixFilePath.value = ''
}

async function pickNarNoiseFile(): Promise<void> {
  const picked = await window.api.pickMedia([{ name: 'Binary', extensions: ['bin'] }])
  if (picked.length) narNoiseFilePath.value = picked[0]
}
function clearNarNoiseFile(): void {
  narNoiseFilePath.value = ''
}

async function pickArtifactsDir(): Promise<void> {
  const picked = await window.api.pickDirectory()
  if (picked) artifactsDir.value = picked
}
function clearArtifactsDir(): void {
  artifactsDir.value = ''
}

// ---------- save ----------
function save(): void {
  // Materialized snapshot: the draft was seeded from the merged descriptor
  // (sampling.json defaults ⊕ the session's previous snapshot) and carries the
  // user's edits on top — every Save re-grounds the session in the CURRENT
  // sampling.json. Save only NORMALIZES the draft (the re-grounding happens on
  // the draft's seeding source — no extra merge here).
  // Seed / duration write DIRECTLY to their own inputs (D1/D7 — never into
  // the snapshot); the LoRA pick persists as musicLora / musicLoraScale
  // (single-storage, D6 — never inside the snapshot either). The seed is
  // already live-synced (emitSeed mirrors every valid edit); Save re-emits
  // the CLAMPED value so out-of-range input is normalized on the way out.
  if (isYue2.value) {
    // Yue2: no routes, no duration CLI flag (C1b), and the AR/NAR LoRA
    // adapters ride the SNAPSHOT (arLora / narLora) — NOT the ACE-Step
    // musicLora direct-write. Seed stays a direct-write (shared storage).
    const snapshot: Yue2SamplingValues = { ...draft }
    const normalized = normalizeYue2Overrides(snapshot, YUE2_FALLBACK)
    if (seedMode.value === 'fixed' && isValidSeed(seedInput.value)) {
      emitSeed(Math.min(Math.floor(seedInput.value as number), SEED_MAX))
    }
    emit('save', normalized)
    // Emit the yue2 top-level request fields (moved from composer)
    emit('yue2Fields', {
      semanticPrefixText: semanticPrefixText.value.trim(),
      semanticPrefixFilePath: semanticPrefixFilePath.value.trim(),
      narNoiseFilePath: narNoiseFilePath.value.trim(),
      artifactsDir: artifactsDir.value.trim()
    })
    return
  }
  if (isAceMusic.value) {
    // ACE Music: no routes, no task field, no LoRA (D4). exec_plan free text
    // is JSON-validated CLIENT-SIDE here (main-side Phase 4 re-validates), so
    // a malformed plan surfaces immediately instead of at generate time.
    const execPlan = typeof draft.execPlan === 'string' ? draft.execPlan.trim() : ''
    if (execPlan) {
      try {
        JSON.parse(execPlan)
      } catch {
        toast('exec_plan is not valid JSON — fix it or clear the field before saving.', 'error')
        return
      }
    }
    const snapshot: AceMusicSamplingValues = { ...draft }
    const normalized = normalizeAceMusicOverrides(snapshot, ACE_MUSIC_FALLBACK)
    if (seedMode.value === 'fixed' && isValidSeed(seedInput.value)) {
      emitSeed(Math.min(Math.floor(seedInput.value as number), SEED_MAX))
    }
    // No floor for ace_music (fractional durations, 0.08–600) — the OTHER of
    // the THREE family-aware floor sites.
    const dur = durationVisible.value && typeof durationInput.value === 'number' && durationInput.value > 0 ? durationInput.value : null
    emit('duration', dur)
    lastEmittedDuration = dur
    emit('save', normalized)
    return
  }
  // ACE-Step: route-ineligible keys are STRIPPED (a route switch must not
  // carry stale values for hidden rows) — derived from the SAME eligibility
  // map the rows read; the virtual audioInput/audioReference channel keys are
  // SKIPPED (not snapshot fields; the composer chips persist independently).
  const r = routeFor(draft.task)
  const snapshot: AceStepSamplingValues = { ...draft, task: draft.task ?? 'text_to_music' }
  for (const [field, list] of Object.entries(ACE_STEP_ROUTE_ELIGIBILITY)) {
    if (field === 'audioInput' || field === 'audioReference') continue
    const ok = list === 'all' || list.includes(r)
    if (!ok) delete (snapshot as Record<string, unknown>)[field]
  }
  const normalized = normalizeAceStepOverrides(snapshot, ACE_STEP_FALLBACK)
  if (seedMode.value === 'fixed' && isValidSeed(seedInput.value)) {
    emitSeed(Math.min(Math.floor(seedInput.value as number), SEED_MAX))
  }
  emit('duration', durationVisible.value && typeof durationInput.value === 'number' && durationInput.value > 0 ? Math.floor(durationInput.value) : null)
  lastEmittedDuration = durationVisible.value && typeof durationInput.value === 'number' && durationInput.value > 0 ? Math.floor(durationInput.value) : null
  emit('lora', { path: loraPath.value.trim(), scale: loraScale.value })
  emit('save', normalized)
}

function reset(): void {
  emit('save', null)
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown, true)
  await nextTick()
  const e = entry.value
  if (!e) return
  const ace = isAceMusic.value
  const yue2 = isYue2.value
  // Seed the draft from the merged descriptor defaults (sampling.json) ⊕ the
  // saved snapshot — the re-grounding pattern: an app update that changes the
  // defaults is picked up on the next Save. Each family reads its OWN snapshot
  // slot (musicYue2Sampling / musicAceMusicSampling / musicSampling) through
  // its own key map.
  const saved = yue2
    ? sessionsStore.active?.inputs?.musicYue2Sampling
    : ace
      ? sessionsStore.active?.inputs?.musicAceMusicSampling
      : sessionsStore.active?.inputs?.musicSampling
  const keyMap = yue2
    ? (YUE2_SAMPLING_KEY_MAP as unknown as Record<string, string>)
    : ace
      ? (ACE_MUSIC_SAMPLING_KEY_MAP as unknown as Record<string, string>)
      : (ACE_STEP_SAMPLING_KEY_MAP as unknown as Record<string, string>)
  for (const [jsonKey, field] of Object.entries(keyMap)) {
    const desc = e[jsonKey] as { default?: unknown } | undefined
    if (!desc || !('default' in desc)) continue
    const raw = saved && Object.prototype.hasOwnProperty.call(saved, field) ? (saved as Record<string, unknown>)[field] : desc.default
    ;(draft as Record<string, unknown>)[field] = raw ?? null
  }
  if (ace) {
    // Clear the OTHER family's fields so a cross-family reopen never carries
    // stale values into the snapshot (Risk #6 — the draft is union-typed and
    // save() spreads it wholesale).
    for (const f of Object.values(ACE_STEP_SAMPLING_KEY_MAP)) {
      if (!(f in ACE_MUSIC_SAMPLING_KEY_MAP)) delete (draft as Record<string, unknown>)[f]
    }
  }
  if (yue2) {
    // Yue2 arm: clear BOTH other families' fields so a cross-family reopen
    // never carries stale values into the snapshot (same Risk #6 rationale).
    for (const f of [...Object.values(ACE_STEP_SAMPLING_KEY_MAP), ...Object.values(ACE_MUSIC_SAMPLING_KEY_MAP)]) {
      if (!(f in YUE2_SAMPLING_KEY_MAP)) delete (draft as Record<string, unknown>)[f]
    }
  }
  if (!ace && !yue2 && !draft.task) draft.task = 'text_to_music'
  // Seed row: live-synced with the composer's seed controls (single shared
  // storage — session.inputs.musicSeed).
  syncSeed()
  // Duration row (ACE-Step: text2music only): the composer's persisted
  // musicDuration.
  const storedDur = sessionsStore.active?.inputs?.musicDuration
  durationInput.value = typeof storedDur === 'number' && storedDur > 0 ? storedDur : null
  // LoRA row: the music-local adapter pick (D6 — ACE-Step only; Yue2 LoRA
  // adapters ride the snapshot instead, seeded by the key-map loop above).
  loraPath.value = ace || yue2 ? '' : sessionsStore.active?.inputs?.musicLora?.path ?? ''
  loraScale.value = ace || yue2 ? null : typeof sessionsStore.active?.inputs?.musicLoraScale === 'number' ? sessionsStore.active!.inputs!.musicLoraScale as number : null
  // Yue2 top-level request fields (moved from composer): seed from session inputs.
  if (yue2) {
    const inp = sessionsStore.active?.inputs
    semanticPrefixText.value = inp?.semanticPrefixText ?? ''
    semanticPrefixFilePath.value = inp?.semanticPrefixFilePath ?? ''
    narNoiseFilePath.value = inp?.narNoiseFilePath ?? ''
    artifactsDir.value = inp?.artifactsDir ?? ''
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Music sampling">
      <header class="dialog-header">
        <h2>Music sampling</h2>
        <span class="muted faint">{{ props.sessionName }}</span>
        <button class="icon close" title="Close" aria-label="Close" @click="emit('close')">×</button>
      </header>

      <div class="dialog-body">
        <p class="faint">{{ isYue2 ? 'Yue2 sampling for this session — Reset to clear.' : isAceMusic ? 'ACE Music sampling for this session — Reset to clear.' : 'ACE-Step sampling for this session — Reset to clear. Route-conditional rows appear per the selected route.' }}</p>

        <!-- Route selector (audio_task choices) — ACE-Step ONLY (yue2 has no
             routes — C1b); drives every conditional row via
             ACE_STEP_ROUTE_ELIGIBILITY. -->
        <label v-if="!isAceMusic && !isYue2 && showOr('audio_task', true)" class="kv-row">
          <span>Route</span>
          <select v-model="draft.task">
            <option v-for="c in taskChoices" :key="c.name" :value="c.name">{{ c.label }}</option>
          </select>
        </label>

        <!-- ===== ACE Music rows ===== -->
        <template v-if="isAceMusic">
          <label v-if="show('backend') || !entry" class="kv-row">
            <span>Backend</span>
            <select v-model="draft.backend">
              <option v-for="c in choices('backend')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="show('backend')" class="faint">Auto = the app detects the best backend from this machine; Best = let audio.cpp auto-select.</p>
          <label v-if="show('steps') || !entry" class="kv-row">
            <span>Steps</span>
            <input v-model.number="draft.steps" type="number" min="1" placeholder="(CLI default)" />
          </label>
          <label v-if="show('sampler') || !entry" class="kv-row">
            <span>Sampler</span>
            <select v-model="draft.sampler">
              <option value="">(CLI default)</option>
              <option v-for="c in choices('sampler')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="show('language') || !entry" class="kv-row">
            <span>Language</span>
            <input v-model="draft.language" type="text" placeholder="(e.g. en)" />
          </label>
        </template>

        <!-- ===== Yue2 rows (C1b / Phase 6) — no Route, no Duration. Rows are
             descriptor-gated off the sampling.json yue2 entry. ===== -->
        <template v-if="isYue2">
          <label v-if="show('backend') || !entry" class="kv-row">
            <span>Backend</span>
            <select v-model="draft.backend">
              <option v-for="c in choices('backend')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="show('backend')" class="faint">Auto = the app detects the best backend from this machine; Best = let audio.cpp auto-select.</p>
          <label v-if="show('cot')" class="kv-row">
            <span>CoT mode</span>
            <select v-model="draft.cot">
              <option v-for="c in choices('cot')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="show('cot')" class="faint">Melody / Full enable the ABC score inputs in the composer; semantic export is forced on for stop_after=semantic.</p>
          <label v-if="show('steps') || !entry" class="kv-row">
            <span>Steps</span>
            <input v-model.number="draft.steps" type="number" min="1" placeholder="(8)" />
          </label>
          <label v-if="show('cfg')" class="kv-row">
            <span>CFG scale</span>
            <input v-model.number="draft.cfg" type="number" step="0.1" min="0" placeholder="(CLI default)" />
          </label>
          <label v-if="show('lyrics_guidance_scale')" class="kv-row">
            <span>Lyrics guidance</span>
            <input v-model.number="draft.lyricsGuidanceScale" type="number" step="0.1" min="0" placeholder="(CLI default)" />
          </label>
          <label v-if="show('collect_artifacts')" class="kv-row">
            <span>Collect artifacts</span>
            <select v-model="draft.collectArtifacts">
              <option :value="null">(unset)</option>
              <option :value="false">False</option>
              <option :value="true">True</option>
            </select>
          </label>
          <p v-if="show('collect_artifacts')" class="faint">Collects semantic.json / score.abc alongside the audio. Exporting semantic.json additionally requires Export semantic = True.</p>
          <label v-if="show('stop_after')" class="kv-row">
            <span>Stop after</span>
            <select v-model="draft.stopAfter">
              <option v-for="c in choices('stop_after')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="show('stop_after')" class="faint">ABC / Semantic are artifact-only runs (no .wav produced) and require CoT = Melody or Full. Semantic export is forced on.</p>
          <label v-if="show('export_semantic')" class="kv-row">
            <span>Export semantic</span>
            <select v-model="draft.exportSemantic">
              <option v-for="c in choices('export_semantic')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="show('vae_gguf')" class="kv-row">
            <span>VAE precision</span>
            <select v-model="draft.vaeGguf">
              <option v-for="c in choices('vae_gguf')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="show('vae_gguf')" class="faint">F32 requires the f32 VAE companion download (f16 is the CLI default).</p>

          <!-- ABC LM sampling group -->
          <label v-if="show('abc_temperature')" class="kv-row">
            <span>ABC temperature</span>
            <input v-model.number="draft.abcTemperature" type="number" step="0.05" min="0" placeholder="(0.7)" />
          </label>
          <label v-if="show('abc_top_p')" class="kv-row">
            <span>ABC top-p</span>
            <input v-model.number="draft.abcTopP" type="number" step="0.05" min="0" max="1" placeholder="(0.9)" />
          </label>
          <label v-if="show('abc_top_k')" class="kv-row">
            <span>ABC top-k</span>
            <input v-model.number="draft.abcTopK" type="number" step="1" min="0" placeholder="(30)" />
          </label>
          <label v-if="show('abc_repetition_penalty')" class="kv-row">
            <span>ABC repetition penalty</span>
            <input v-model.number="draft.abcRepetitionPenalty" type="number" step="0.05" min="0" placeholder="(1.005)" />
          </label>
          <label v-if="show('abc_penalty_window')" class="kv-row">
            <span>ABC penalty window</span>
            <input v-model.number="draft.abcPenaltyWindow" type="number" step="1" min="0" placeholder="(100)" />
          </label>
          <label v-if="show('abc_min_tokens')" class="kv-row">
            <span>ABC min tokens</span>
            <input v-model.number="draft.abcMinTokens" type="number" step="1" min="0" placeholder="(32)" />
          </label>
          <label v-if="show('abc_max_tokens')" class="kv-row">
            <span>ABC max tokens</span>
            <input v-model.number="draft.abcMaxTokens" type="number" step="1" min="0" placeholder="(4096)" />
          </label>
          <p v-if="show('abc_max_tokens')" class="faint">Max tokens must be ≥ min tokens.</p>

          <!-- Semantic LM sampling group -->
          <label v-if="show('semantic_temperature')" class="kv-row">
            <span>Semantic temperature</span>
            <input v-model.number="draft.semanticTemperature" type="number" step="0.05" min="0" placeholder="(1.0)" />
          </label>
          <label v-if="show('semantic_top_p')" class="kv-row">
            <span>Semantic top-p</span>
            <input v-model.number="draft.semanticTopP" type="number" step="0.05" min="0" max="1" placeholder="(0.95)" />
          </label>
          <label v-if="show('semantic_top_k')" class="kv-row">
            <span>Semantic top-k</span>
            <input v-model.number="draft.semanticTopK" type="number" step="1" min="0" placeholder="(100)" />
          </label>
          <label v-if="show('semantic_repetition_penalty')" class="kv-row">
            <span>Semantic repetition penalty</span>
            <input v-model.number="draft.semanticRepetitionPenalty" type="number" step="0.05" min="0" placeholder="(1.2)" />
          </label>
          <label v-if="show('semantic_penalty_window')" class="kv-row">
            <span>Semantic penalty window</span>
            <input v-model.number="draft.semanticPenaltyWindow" type="number" step="1" min="0" placeholder="(50)" />
          </label>
          <label v-if="show('semantic_min_tokens')" class="kv-row">
            <span>Semantic min tokens</span>
            <input v-model.number="draft.semanticMinTokens" type="number" step="1" min="0" placeholder="(200)" />
          </label>
          <label v-if="show('semantic_max_tokens')" class="kv-row">
            <span>Semantic max tokens</span>
            <input v-model.number="draft.semanticMaxTokens" type="number" step="1" min="0" placeholder="(9000)" />
          </label>
          <p v-if="show('semantic_max_tokens')" class="faint">Max tokens must be ≥ min tokens.</p>

          <!-- Yue2 top-level request fields (moved from composer) -->
          <label class="kv-row">
            <span>Semantic prefix (JSON)</span>
            <textarea v-model="semanticPrefixText" rows="2" placeholder='JSON array of ints 0–32767 (optional)'></textarea>
          </label>
          <div class="kv-row">
            <span>semantic_prefix_file</span>
            <div class="file-picker-row">
              <span v-if="semanticPrefixFilePath" class="chip-label mono" :title="semanticPrefixFilePath">{{ mediaBaseName(semanticPrefixFilePath) }}</span>
              <button v-if="semanticPrefixFilePath" class="icon" title="Clear" @click="clearSemanticPrefixFile()">×</button>
              <button v-else class="icon" title="Pick .json" @click="pickSemanticPrefixFile()">…</button>
            </div>
          </div>
          <div class="kv-row">
            <span>nar_noise_file</span>
            <div class="file-picker-row">
              <span v-if="narNoiseFilePath" class="chip-label mono" :title="narNoiseFilePath">{{ mediaBaseName(narNoiseFilePath) }}</span>
              <button v-if="narNoiseFilePath" class="icon" title="Clear" @click="clearNarNoiseFile()">×</button>
              <button v-else class="icon" title="Pick .bin" @click="pickNarNoiseFile()">…</button>
            </div>
          </div>
          <div class="kv-row">
            <span>artifacts_dir</span>
            <div class="file-picker-row">
              <span v-if="artifactsDir" class="chip-label mono" :title="artifactsDir">{{ artifactsDir }}</span>
              <button v-if="artifactsDir" class="icon" title="Clear" @click="clearArtifactsDir()">×</button>
              <button v-else class="icon" title="Pick directory" @click="pickArtifactsDir()">…</button>
            </div>
          </div>
        </template>

        <!-- ===== Common (all routes) — ACE-Step only ===== -->
        <template v-if="!isAceMusic && !isYue2">
        <label v-if="rowVisible('backend', 'backend') || !entry" class="kv-row">
          <span>Backend</span>
          <select v-model="draft.backend">
            <option v-for="c in choices('backend')" :key="c.name" :value="c.name">{{ c.label }}</option>
          </select>
        </label>
        <p v-if="rowVisible('backend', 'backend')" class="faint">Auto = the app detects the best backend from this machine; Best = let audio.cpp auto-select.</p>
        <label v-if="rowVisible('steps', 'steps') || !entry" class="kv-row">
          <span>Steps</span>
          <input v-model.number="draft.steps" type="number" min="1" max="64" placeholder="(CLI default)" />
        </label>
        <label v-if="rowVisible('cfg', 'cfg') || !entry" class="kv-row">
          <span>CFG scale</span>
          <input v-model.number="draft.cfg" type="number" step="0.1" min="0" placeholder="(route default)" />
        </label>
        <label v-if="rowVisible('sampler', 'sampler') || !entry" class="kv-row">
          <span>Sampler</span>
          <select v-model="draft.sampler">
            <option value="">(CLI default)</option>
            <option v-for="c in choices('sampler')" :key="c.name" :value="c.name">{{ c.label }}</option>
          </select>
        </label>
        <label v-if="rowVisible('audio_shift', 'shift') || !entry" class="kv-row">
          <span>Schedule shift</span>
          <input v-model.number="draft.shift" type="number" step="0.1" min="0" placeholder="(route default)" />
        </label>
        <label v-if="rowVisible('negative', 'negative') || !entry" class="kv-row">
          <span>Negative prompt</span>
          <textarea v-model="draft.negative" rows="2" placeholder="(CLI default)"></textarea>
        </label>
        </template>

        <!-- Seed (all routes) — writes DIRECTLY to musicSeed (D1); never
             folded into the snapshot. -->
        <label v-if="show('steps') || !entry" class="kv-row">
          <span>Seed</span>
          <input v-model.number="seedInput" type="number" min="0" :max="SEED_MAX" step="1" :disabled="seedMode === 'random'" placeholder="(random)" />
          <select v-model="seedMode" class="seed-mode">
            <option value="random">random</option>
            <option value="fixed">fixed</option>
          </select>
          <button v-if="seedMode === 'fixed'" class="dice" title="New random seed" aria-label="New random seed" @click.prevent="seedInput = randomSeed()">🎲</button>
        </label>

        <!-- Duration — writes DIRECTLY to musicDuration. ACE-Step: text2music
             ONLY (D7), integer floor; ace_music: always visible, fractional
             0.08–600 (the empty value applies the CLI default). -->
        <label v-if="durationVisible" class="kv-row">
          <span>Duration (s)</span>
          <input v-model.number="durationInput" type="number" :min="isAceMusic ? '0.08' : '1'" :step="isAceMusic ? '0.01' : '1'" max="600" placeholder="(auto)" />
        </label>

        <!-- ===== ACE Music: Streaming (revealed by the mode toggle) ===== -->
        <template v-if="isAceMusic && draft.mode === 'streaming'">
          <label v-if="show('stream_chunk_policy')" class="kv-row">
            <span>Chunk policy</span>
            <select v-model="draft.streamChunkPolicy">
              <option value="">(unset)</option>
              <option v-for="c in choices('stream_chunk_policy')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="show('stream_chunk_policy')" class="faint">Grow is experimental — extra renders per event can change the sound for the same seed.</p>
          <label v-if="show('stream_frames_per_event')" class="kv-row">
            <span>Frames per event</span>
            <input v-model.number="draft.streamFramesPerEvent" type="number" min="32" max="768" step="1" placeholder="(policy, 32–768)" />
          </label>
        </template>

        <!-- ===== Metadata (ACE-Step: text2music / complete). For ace_music the
             trio's descriptor entries are show:false, so the gating hides them. -->
        <template v-if="!isAceMusic && !isYue2">
        <label v-if="rowVisible('audio_bpm', 'bpm') || !entry" class="kv-row">
          <span>BPM</span>
          <input v-model.number="draft.bpm" type="number" min="1" max="400" step="1" placeholder="(auto)" />
        </label>
        <label v-if="rowVisible('audio_key_scale', 'keyscale') || !entry" class="kv-row">
          <span>Key scale</span>
          <select v-model="draft.keyscale">
            <option value="">(auto)</option>
            <option v-for="c in choices('audio_key_scale')" :key="c.name" :value="c.name">{{ c.label }}</option>
          </select>
        </label>
        <label v-if="rowVisible('audio_time_signature', 'timeSignature') || !entry" class="kv-row">
          <span>Time signature</span>
          <select v-model="draft.timeSignature">
            <option value="">(auto)</option>
            <option v-for="c in choices('audio_time_signature')" :key="c.name" :value="c.name">{{ c.label }}</option>
          </select>
        </label>
        <label v-if="rowVisible('audio_language', 'language') || !entry" class="kv-row">
          <span>Language</span>
          <input v-model="draft.language" type="text" placeholder="(e.g. en)" />
        </label>

        <!-- ===== Route-specific (ACE-Step only) ===== -->
        <label v-if="rowVisible('track_name', 'trackName')" class="kv-row">
          <span>Track name</span>
          <input v-model="draft.trackName" type="text" placeholder="(none)" />
        </label>
        <label v-if="rowVisible('complete_track_classes', 'completeTrackClasses')" class="kv-row">
          <span>Track classes</span>
          <input v-model="draft.completeTrackClasses" type="text" placeholder="(e.g. vocals or a JSON array)" />
        </label>
        <label v-if="rowVisible('audio_repaint_start', 'repaintStart')" class="kv-row">
          <span>Repaint start (s)</span>
          <input v-model.number="draft.repaintStart" type="number" min="0" step="0.1" />
        </label>
        <label v-if="rowVisible('audio_repaint_end', 'repaintEnd')" class="kv-row">
          <span>Repaint end (s)</span>
          <input v-model.number="draft.repaintEnd" type="number" min="0" step="0.1" />
        </label>
        <label v-if="rowVisible('audio_repaint_mode', 'repaintMode')" class="kv-row">
          <span>Repaint mode</span>
          <select v-model="draft.repaintMode">
            <option value="">(none)</option>
            <option v-for="c in choices('audio_repaint_mode')" :key="c.name" :value="c.name">{{ c.label }}</option>
          </select>
        </label>
        <label v-if="rowVisible('audio_repaint_strength', 'repaintStrength')" class="kv-row">
          <span>Repaint strength</span>
          <input v-model.number="draft.repaintStrength" type="number" step="0.05" min="0" max="1" placeholder="(0.5)" />
        </label>
        <label v-if="rowVisible('audio_cover_strength', 'coverStrength')" class="kv-row">
          <span>Cover strength</span>
          <input v-model.number="draft.coverStrength" type="number" step="0.05" min="0" placeholder="(1.0)" />
        </label>
        <label v-if="rowVisible('audio_cover_noise_strength', 'coverNoiseStrength')" class="kv-row">
          <span>Cover noise</span>
          <input v-model.number="draft.coverNoiseStrength" type="number" step="0.05" min="0" placeholder="(0.0)" />
        </label>
        </template>

        <!-- ===== Advanced (collapsible) ===== -->
        <button class="advanced-toggle" type="button" @click="showAdvanced = !showAdvanced">
          {{ showAdvanced ? '▾' : '▸' }} Advanced
        </button>
        <div v-if="showAdvanced" class="advanced">
          <!-- ===== ACE Music advanced rows ===== -->
          <template v-if="isAceMusic">
            <label v-if="show('llm_weight_type')" class="kv-row">
              <span>LLM weight type</span>
              <select v-model="draft.llmWeightType">
                <option value="">(none)</option>
                <option v-for="c in choices('llm_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('dit_weight_type')" class="kv-row">
              <span>DiT weight type</span>
              <select v-model="draft.ditWeightType">
                <option value="">(none)</option>
                <option v-for="c in choices('dit_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('text_encoder_weight_type')" class="kv-row">
              <span>Text encoder weight type</span>
              <select v-model="draft.textEncoderWeightType">
                <option value="">(none)</option>
                <option v-for="c in choices('text_encoder_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('vae_weight_type')" class="kv-row">
              <span>VAE weight type</span>
              <select v-model="draft.vaeWeightType">
                <option value="">(none)</option>
                <option v-for="c in choices('vae_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <p v-if="show('vae_weight_type')" class="faint">VAE F32 requires exec_plan with the ggml decoder implementation.</p>
            <label v-if="show('perf_mode')" class="kv-row">
              <span>Perf mode</span>
              <select v-model="draft.perfMode">
                <option value="">(none)</option>
                <option v-for="c in choices('perf_mode')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <p v-if="show('perf_mode')" class="faint">CUDA presets packed projections (and offline-only pipeline overlap); explicit values override.</p>
            <label v-if="show('packed_projections')" class="kv-row">
              <span>Packed projections</span>
              <select v-model="draft.packedProjections">
                <option :value="null">(unset)</option>
                <option :value="false">False</option>
                <option :value="true">True</option>
              </select>
            </label>
            <p v-if="show('packed_projections')" class="faint">Packing can change generated tokens (reproducibility).</p>
            <label v-if="show('pipeline_overlap')" class="kv-row">
              <span>Pipeline overlap</span>
              <select v-model="draft.pipelineOverlap">
                <option :value="null">(unset)</option>
                <option :value="false">False</option>
                <option :value="true">True</option>
              </select>
            </label>
            <p v-if="show('pipeline_overlap')" class="faint">Requires offline + CUDA; incompatible with streaming mode.</p>
            <label v-if="show('kv_cache_alignment')" class="kv-row">
              <span>KV cache alignment</span>
              <input v-model.number="draft.kvCacheAlignment" type="number" min="1" max="24576" step="1" placeholder="(policy, 1–24576)" />
            </label>
            <p v-if="show('kv_cache_alignment')" class="faint">Padding can change generated tokens (reproducibility).</p>
            <label v-if="show('decoder_implicit_gemm')" class="kv-row">
              <span>Decoder implicit GEMM</span>
              <select v-model="draft.decoderImplicitGemm">
                <option v-for="c in choices('decoder_implicit_gemm')" :key="c.name" :value="c.name === 'none' ? null : c.name === 'true' ? true : false">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('decoder_direct_output_conv')" class="kv-row">
              <span>Decoder direct output conv</span>
              <select v-model="draft.decoderDirectOutputConv">
                <option :value="null">(unset)</option>
                <option :value="false">False</option>
                <option :value="true">True</option>
              </select>
            </label>
            <p v-if="show('decoder_direct_output_conv')" class="faint">Requires CUDA and an exec_plan with the ggml decoder implementation.</p>
            <label v-if="show('decoder_tile_frames')" class="kv-row">
              <span>Decoder tile frames</span>
              <input v-model.number="draft.decoderTileFrames" type="number" min="33" step="1" placeholder="(policy, ≥33)" />
            </label>
            <label v-if="show('mem_saver')" class="kv-row">
              <span>Mem saver</span>
              <select v-model="draft.memSaver">
                <option :value="null">(unset)</option>
                <option :value="false">False</option>
                <option :value="true">True</option>
              </select>
            </label>
            <label v-if="show('generate_score')" class="kv-row">
              <span>Generate score</span>
              <select v-model="draft.generateScore">
                <option :value="null">(unset)</option>
                <option :value="false">False</option>
                <option :value="true">True</option>
              </select>
            </label>
            <label v-if="show('loop_depth')" class="kv-row">
              <span>Loop depth</span>
              <select v-model="draft.loopDepth">
                <option :value="null">(policy)</option>
                <option v-for="c in choices('loop_depth')" :key="c.name" :value="Number(c.name)">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('exec_plan')" class="kv-row">
              <span>exec_plan (JSON)</span>
              <textarea v-model="draft.execPlan" rows="2" placeholder='(e.g. {"decoder":{"impl":"ggml"}})'></textarea>
            </label>
            <p v-if="show('exec_plan')" class="faint">Advanced execution-plan JSON — validated on Save and emitted verbatim.</p>
          </template>

          <!-- ===== Yue2 advanced rows (weight types, perf, LoRA) ===== -->
          <template v-if="isYue2">
            <label v-if="show('weight_type')" class="kv-row">
              <span>Weight type</span>
              <select v-model="draft.weightType">
                <option value="">(none)</option>
                <option v-for="c in choices('weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('model_weight_type')" class="kv-row">
              <span>Model weight type</span>
              <select v-model="draft.modelWeightType">
                <option value="">(none)</option>
                <option v-for="c in choices('model_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('vae_weight_type')" class="kv-row">
              <span>VAE weight type</span>
              <select v-model="draft.vaeWeightType">
                <option value="">(none)</option>
                <option v-for="c in choices('vae_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('attention')" class="kv-row">
              <span>Attention</span>
              <select v-model="draft.attention">
                <option value="">(none)</option>
                <option v-for="c in choices('attention')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('perf_mode')" class="kv-row">
              <span>Perf mode</span>
              <select v-model="draft.perfMode">
                <option value="">(none)</option>
                <option v-for="c in choices('perf_mode')" :key="c.name" :value="c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('packed_projections')" class="kv-row">
              <span>Packed projections</span>
              <select v-model="draft.packedProjections">
                <option value="">(none)</option>
                <option v-for="c in choices('packed_projections')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('mem_saver')" class="kv-row">
              <span>Mem saver</span>
              <select v-model="draft.memSaver">
                <option value="">(none)</option>
                <option v-for="c in choices('mem_saver')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('nar_prefix_cache')" class="kv-row">
              <span>NAR prefix cache</span>
              <select v-model="draft.narPrefixCache">
                <option value="">(none)</option>
                <option v-for="c in choices('nar_prefix_cache')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('compact_kv')" class="kv-row">
              <span>Compact KV</span>
              <select v-model="draft.compactKv">
                <option value="">(none)</option>
                <option v-for="c in choices('compact_kv')" :key="c.name" :value="c.name === 'none' ? null : c.name">{{ c.label }}</option>
              </select>
            </label>
            <label v-if="show('kv_cache_alignment')" class="kv-row">
              <span>KV cache alignment</span>
              <input v-model.number="draft.kvCacheAlignment" type="number" min="1" step="1" placeholder="(policy)" />
            </label>
            <label v-if="show('vae_tile_frames')" class="kv-row">
              <span>VAE tile frames</span>
              <input v-model.number="draft.vaeTileFrames" type="number" min="1" step="1" placeholder="(policy)" />
            </label>
            <label v-if="show('attention_tile_rows')" class="kv-row">
              <span>Attention tile rows</span>
              <input v-model.number="draft.attentionTileRows" type="number" min="1" step="1" placeholder="(policy)" />
            </label>
            <label v-if="show('model_weight_context_mb')" class="kv-row">
              <span>Model weight context (MB)</span>
              <input v-model.number="draft.modelWeightContextMb" type="number" min="0" step="1" placeholder="(auto)" />
            </label>
            <label v-if="show('vae_weight_context_mb')" class="kv-row">
              <span>VAE weight context (MB)</span>
              <input v-model.number="draft.vaeWeightContextMb" type="number" min="0" step="1" placeholder="(auto)" />
            </label>
            <label v-if="show('ar_prefill_graph_arena_mb')" class="kv-row">
              <span>AR prefill arena (MB)</span>
              <input v-model.number="draft.arPrefillGraphArenaMb" type="number" min="0" step="1" placeholder="(auto)" />
            </label>
            <label v-if="show('ar_decode_graph_arena_mb')" class="kv-row">
              <span>AR decode arena (MB)</span>
              <input v-model.number="draft.arDecodeGraphArenaMb" type="number" min="0" step="1" placeholder="(auto)" />
            </label>
            <label v-if="show('nar_graph_arena_mb')" class="kv-row">
              <span>NAR arena (MB)</span>
              <input v-model.number="draft.narGraphArenaMb" type="number" min="0" step="1" placeholder="(auto)" />
            </label>
            <label v-if="show('vae_graph_arena_mb')" class="kv-row">
              <span>VAE arena (MB)</span>
              <input v-model.number="draft.vaeGraphArenaMb" type="number" min="0" step="1" placeholder="(auto)" />
            </label>
            <label v-if="show('nar_window_frames')" class="kv-row">
              <span>NAR window frames</span>
              <input v-model.number="draft.narWindowFrames" type="number" min="1" step="1" placeholder="(policy)" />
            </label>
            <label v-if="show('nar_overlap_frames')" class="kv-row">
              <span>NAR overlap frames</span>
              <input v-model.number="draft.narOverlapFrames" type="number" min="0" step="1" placeholder="(policy)" />
            </label>
            <p v-if="show('nar_overlap_frames')" class="faint">Overlap must be less than the window (overlap < window).</p>

            <!-- AR / NAR LoRA adapters (A6) — SNAPSHOT fields (arLora / narLora
                 + scales ride the Yue2SamplingValues snapshot). -->
            <label v-if="show('ar_lora') || isYue2" class="kv-row">
              <span>AR LoRA</span>
              <input :value="draft.arLora ?? ''" type="text" placeholder="(none)" readonly />
              <button class="pick" title="Pick a SafeTensors file" @click="pickArLoraFile">File…</button>
              <button v-if="draft.arLora" class="pick" title="Clear" @click="draft.arLora = null">×</button>
            </label>
            <label v-if="show('ar_lora_scale')" class="kv-row">
              <span>AR LoRA scale</span>
              <input v-model.number="draft.arLoraScale" type="number" step="0.05" min="0" placeholder="(1.0)" />
            </label>
            <label v-if="show('nar_lora') || isYue2" class="kv-row">
              <span>NAR LoRA</span>
              <input :value="draft.narLora ?? ''" type="text" placeholder="(none)" readonly />
              <button class="pick" title="Pick a SafeTensors file" @click="pickNarLoraFile">File…</button>
              <button v-if="draft.narLora" class="pick" title="Clear" @click="draft.narLora = null">×</button>
            </label>
            <label v-if="show('nar_lora_scale')" class="kv-row">
              <span>NAR LoRA scale</span>
              <input v-model.number="draft.narLoraScale" type="number" step="0.05" min="0" placeholder="(1.0)" />
            </label>
          </template>

          <!-- ===== ACE-Step advanced rows ===== -->
          <template v-if="!isAceMusic && !isYue2">
          <!-- Planner LM (text2music / complete / lego) -->
          <label v-if="rowVisible('audio_lm_temperature', 'lmTemperature')" class="kv-row">
            <span>LM temperature</span>
            <input v-model.number="draft.lmTemperature" type="number" step="0.05" min="0" placeholder="(0.85)" />
          </label>
          <label v-if="rowVisible('audio_lm_guidance_scale', 'lmGuidanceScale')" class="kv-row">
            <span>LM guidance</span>
            <input v-model.number="draft.lmGuidanceScale" type="number" step="0.1" min="0" placeholder="(2.0)" />
          </label>
          <label v-if="rowVisible('audio_lm_top_k', 'lmTopK')" class="kv-row">
            <span>LM top-k</span>
            <input v-model.number="draft.lmTopK" type="number" step="1" min="0" placeholder="(0 = disabled)" />
          </label>
          <label v-if="rowVisible('audio_lm_top_p', 'lmTopP')" class="kv-row">
            <span>LM top-p</span>
            <input v-model.number="draft.lmTopP" type="number" step="0.05" min="0" max="1" placeholder="(0.9)" />
          </label>
          <label v-if="rowVisible('audio_lm_repetition_penalty', 'lmRepetitionPenalty')" class="kv-row">
            <span>LM repetition penalty</span>
            <input v-model.number="draft.lmRepetitionPenalty" type="number" step="0.05" min="0" placeholder="(1.0)" />
          </label>
          <label v-if="rowVisible('audio_codes', 'audioCodes')" class="kv-row">
            <span>Audio codes</span>
            <textarea v-model="draft.audioCodes" rows="2" placeholder="(ACE semantic code text — skips planner token generation)"></textarea>
          </label>

          <!-- Performance (all routes) -->
          <label v-if="rowVisible('weight_type', 'weightType')" class="kv-row">
            <span>Weight type</span>
            <select v-model="draft.weightType">
              <option value="">(native)</option>
              <option v-for="c in choices('weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('audio_dit_attention', 'ditAttention')" class="kv-row">
            <span>DiT attention</span>
            <select v-model="draft.ditAttention">
              <option value="">(auto)</option>
              <option v-for="c in choices('audio_dit_attention')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('audio_perf_mode', 'perfMode')" class="kv-row">
            <span>Perf mode</span>
            <select v-model="draft.perfMode">
              <option value="">(off)</option>
              <option v-for="c in choices('audio_perf_mode')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <p v-if="rowVisible('audio_perf_mode', 'perfMode')" class="faint">CUDA perf mode presets the planner projection/decode keys below to true; explicit values override.</p>
          <label v-if="rowVisible('planner_weight_type', 'plannerWeightType')" class="kv-row">
            <span>Planner weight type</span>
            <select v-model="draft.plannerWeightType">
              <option value="">(inherit)</option>
              <option v-for="c in choices('planner_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('text_encoder_weight_type', 'textEncoderWeightType')" class="kv-row">
            <span>Text encoder weight type</span>
            <select v-model="draft.textEncoderWeightType">
              <option value="">(inherit)</option>
              <option v-for="c in choices('text_encoder_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('vae_weight_type', 'vaeWeightType')" class="kv-row">
            <span>VAE weight type</span>
            <select v-model="draft.vaeWeightType">
              <option value="">(inherit)</option>
              <option v-for="c in choices('vae_weight_type')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('audio_vae_tile_frames', 'vaeTileFrames')" class="kv-row">
            <span>VAE tile frames</span>
            <input v-model.number="draft.vaeTileFrames" type="number" min="1" step="1" placeholder="(policy)" />
          </label>
          <label v-if="rowVisible('audio_vae_tile_overlap_frames', 'vaeTileOverlapFrames')" class="kv-row">
            <span>VAE tile overlap</span>
            <input v-model.number="draft.vaeTileOverlapFrames" type="number" min="0" step="1" placeholder="(policy)" />
          </label>
          <p class="faint">Tile overlap must be less than half the tile capacity (2 × overlap < tile frames).</p>
          <label v-if="rowVisible('audio_mem_saver', 'memSaver')" class="kv-row">
            <span>Mem saver</span>
            <select v-model="draft.memSaver">
              <option :value="null">(unset)</option>
              <option :value="false">False</option>
              <option :value="true">True</option>
            </select>
          </label>

          <!-- Planner perf keys (text2music / complete / lego) -->
          <label v-if="rowVisible('planner_prefix_bucketing', 'plannerPrefixBucketing')" class="kv-row">
            <span>Prefix bucketing</span>
            <select v-model="draft.plannerPrefixBucketing">
              <option :value="null">(unset)</option>
              <option :value="true">True</option>
              <option :value="false">False</option>
            </select>
          </label>
          <label v-if="rowVisible('planner_fused_projections', 'plannerFusedProjections')" class="kv-row">
            <span>Fused projections</span>
            <select v-model="draft.plannerFusedProjections">
              <option v-for="c in choices('planner_fused_projections')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('planner_f16_decode', 'plannerF16Decode')" class="kv-row">
            <span>F16 decode</span>
            <select v-model="draft.plannerF16Decode">
              <option v-for="c in choices('planner_f16_decode')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>
          <label v-if="rowVisible('planner_independent_cfg_prefill', 'plannerIndependentCfgPrefill')" class="kv-row">
            <span>Independent CFG prefill</span>
            <select v-model="draft.plannerIndependentCfgPrefill">
              <option v-for="c in choices('planner_independent_cfg_prefill')" :key="c.name" :value="c.name">{{ c.label }}</option>
            </select>
          </label>

          <!-- LoRA (music-local single-adapter pick, D6) — a SafeTensors FILE
               or a PEFT DIRECTORY; NOT the image inputs.lora dir shape. -->
          <label v-if="show('lora')" class="kv-row">
            <span>LoRA adapter</span>
            <input :value="loraPath" type="text" placeholder="(none)" readonly />
            <button class="pick" title="Pick a SafeTensors file" @click="pickLoraFile">File…</button>
            <button class="pick" title="Pick a PEFT directory" @click="pickLoraDir">Dir…</button>
            <button v-if="loraPath" class="pick" title="Clear" @click="clearLora">×</button>
          </label>
          <p v-if="show('lora')" class="faint">LoRA: one adapter (SafeTensors file or PEFT directory). Adapter changes require a new session.</p>
          <label v-if="show('lora_scale')" class="kv-row">
            <span>LoRA scale</span>
            <input v-model.number="loraScale" type="number" step="0.05" min="0" placeholder="(1.0)" />
          </label>
          </template>
        </div>
      </div>

      <footer class="dialog-footer">
        <button @click="reset()">Reset</button>
        <button @click="emit('close')">Cancel</button>
        <button class="primary" @click="save()">Save</button>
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
  max-height: min(80vh, 720px);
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
.dialog-header .muted {
  margin-left: auto;
}
.dialog-header .close {
  margin-left: auto;
}
.dialog-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 12px 16px 16px;
  gap: 10px;
  overflow-y: auto;
}
.kv-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.kv-row > span {
  flex-shrink: 0;
  font-size: 13px;
  color: var(--text-dim);
}
.kv-row input,
.kv-row select,
.kv-row textarea {
  flex: 1;
  min-width: 0;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 6px 8px;
  color: var(--text);
  font-size: 13px;
}
.kv-row .seed-mode {
  flex: 0 0 auto;
  width: 96px;
}
.kv-row .dice,
.kv-row .pick {
  flex: 0 0 auto;
  padding: 5px 9px;
  font-size: 14px;
  line-height: 1;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  cursor: pointer;
}
.advanced-toggle {
  align-self: flex-start;
  background: none;
  border: none;
  color: var(--text-dim);
  font-size: 13px;
  cursor: pointer;
  padding: 4px 0;
}
.advanced {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 0 0 8px;
  border-left: 2px solid var(--border);
}
.faint {
  font-size: 12px;
  color: var(--text-dim);
}
.dialog-footer {
  display: flex;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
}
</style>