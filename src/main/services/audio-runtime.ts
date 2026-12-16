/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'
import extractZip from 'extract-zip'
import type { AudioRuntimeVersionInfo, DownloadProgress } from '@shared/types'
import { loadAudioRuntimeConfig } from './config'
import { dataRoot } from './data'
import { downloadFile } from './download'
import { AUDIO_DOWNLOAD_PREFIX, getRuntimeState, runtimeInflight, trackRuntimeDownload } from './downloads'
import { createSettingsService } from './settings'

/**
 * Audio runtime service (plans/audio-cpp-text-to-music.md Phase 3): downloads
 * + extracts the audio.cpp (`audiocpp_cli`) build for the detected platform
 * into `data/bin/audio/<version>/`. Mirrors the llm-runtime.ts shape (a
 * second-generation runtime downloaded once per machine, NOT shipped in the
 * installer; a module-level in-flight promise dedupes concurrent callers so
 * the init pipeline and a lazy generate retry never double-download) with the
 * runtime.ts multi-archive shape (a CUDA build ships a separate `*_dep`
 * cudart companion archive that must land in the SAME directory as the main
 * archive — DLL dependencies).
 *
 * Deviations from llm-runtime.ts (per the plan):
 * - Version ranking parses `major.minor.patch` semver numerically (0.9.8 <
 *   0.10.0 — the llm-runtime `bNNNN` ranker does not fit audio.cpp's version
 *   scheme), with a lexicographic fallback for keys that do not fit.
 * - The companion archive suffix is `_dep` (not `_lib`).
 * - Binary candidates: `audiocpp_cli` / `audiocpp_cli.exe`.
 */

/** data/bin/audio — the live audio.cpp install root (survives app updates). */
export function audioRoot(): string {
  return join(dataRoot(), 'bin', 'audio')
}

/** data/bin/audio/<version> — the per-version install dir. */
function audioVersionDir(version: string): string {
  return join(audioRoot(), version)
}

/** data/tmp/audio — staged download dir. */
function tmpRoot(): string {
  return join(dataRoot(), 'tmp', 'audio')
}

/** Binary names to look for, in order (Windows first on win32). */
const binaryCandidates: string[] =
  process.platform === 'win32' ? ['audiocpp_cli.exe', 'audiocpp_cli'] : ['audiocpp_cli']

/**
 * Parse an audio version key into a numeric triple + optional suffix.
 * Accepted shapes: `major.minor[.patch]` (bare) and the same followed by a
 * `-suffix` (e.g. `0.9.8-mr3-acemusic`). The suffix is an UPDATED variant of
 * the base, so a suffixed key outranks the bare base and two suffixed keys
 * compare suffix segments (split on `-`, numeric segments numerically, the
 * rest lexicographically — e.g. `mr10 > mr3`). Returns `undefined` when the
 * key does not fit the shape — callers rank unparseable keys BELOW every
 * parseable one (a malformed key is not a newer release than a valid one).
 */
export function parseAudioVersion(key: string): { nums: [number, number, number]; suffix?: string } | undefined {
  const m = key.match(/^(\d+)\.(\d+)(?:\.(\d+))?(?:-(.+))?$/)
  if (!m) return undefined
  return {
    nums: [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)],
    ...(m[4] !== undefined ? { suffix: m[4] } : {})
  }
}

/**
 * Compare two suffix strings segment-wise: split on `-`, compare segment by
 * segment — numeric segments numerically, everything else lexicographically
 * (so `mr10 > mr3`, `mr3-acemusic` vs `mr3-cpu` falls through to the segment
 * text compare). Returns 1/0/-1.
 */
function compareSuffixes(a: string, b: string): number {
  const sa = a.split('-')
  const sb = b.split('-')
  const len = Math.max(sa.length, sb.length)
  for (let i = 0; i < len; i++) {
    const x = sa[i]
    const y = sb[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const nx = Number(x)
      const ny = Number(y)
      if (nx > ny) return 1
      if (nx < ny) return -1
      continue
    }
    if (xn !== yn) return xn ? 1 : -1 // numeric segment outranks text
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}

/**
 * Compare two audio version keys: returns >0 when `a` is newer than `b`.
 * Unparseable keys rank BELOW every parseable one (mutual unparseable pairs
 * compare lexicographically as a stable fallback); among parseable keys the
 * numeric triple wins first, then a suffixed key outranks the bare base,
 * then suffixes compare via `compareSuffixes()`.
 */
export function compareAudioVersions(a: string, b: string): number {
  const pa = parseAudioVersion(a)
  const pb = parseAudioVersion(b)
  if (!pa || !pb) {
    if (pa && !pb) return 1
    if (!pa && pb) return -1
    return a > b ? 1 : a < b ? -1 : 0
  }
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1
  }
  const hasA = pa.suffix !== undefined
  const hasB = pb.suffix !== undefined
  if (hasA !== hasB) return hasA ? 1 : -1
  if (hasA && hasB) {
    const c = compareSuffixes(pa.suffix as string, pb.suffix as string)
    if (c !== 0) return c
  }
  return 0
}

/**
 * The newest release key from audio_runtime.json — ranked with
 * `compareAudioVersions()` (numeric semver, suffixed variants of the same
 * base outranking the bare base, numeric-aware suffix segments, lexicographic
 * fallback for keys that do not fit). Undefined when the config carries no
 * releases (or the file is missing — loadAudioRuntimeConfig throws, which the
 * caller treats as "no runtime available"). Superseded version dirs persist
 * on disk (the data/runtime/<version>/ convention — no pruning for v1).
 */
export function latestAudioVersion(): string | undefined {
  let releases: Record<string, Record<string, string>>
  try {
    releases = loadAudioRuntimeConfig().releases ?? {}
  } catch {
    return undefined
  }
  const keys = Object.keys(releases)
  if (keys.length === 0) return undefined
  return keys.reduce((best, k) => (compareAudioVersions(k, best) > 0 ? k : best))
}

/**
 * Find the audiocpp_cli binary inside a version dir — root plus a bounded
 * recursive search (release archives sometimes nest a versioned folder; the
 * findBinaryIn pattern from llm-runtime.ts). Without `version`, the latest
 * release key is used.
 */
export function findAudioCliBinary(version?: string): string | undefined {
  const v = version ?? latestAudioVersion()
  if (!v) return undefined
  const dir = audioVersionDir(v)
  if (!existsSync(dir)) return undefined
  return findBinaryIn(dir, 0)
}

function findBinaryIn(dir: string, depth: number): string | undefined {
  for (const name of binaryCandidates) {
    const p = join(dir, name)
    if (existsSync(p) && statSync(p).isFile()) return p
  }
  if (depth >= 3) return undefined
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return undefined
  }
  for (const name of entries) {
    const sub = join(dir, name)
    if (!statSync(sub).isDirectory()) continue
    const found = findBinaryIn(sub, depth + 1)
    if (found) return found
  }
  return undefined
}

/** The archive strategy for a URL — zip on Windows, tar.gz elsewhere. */
function archiveKind(url: string): 'zip' | 'tar.gz' {
  return url.toLowerCase().endsWith('.zip') ? 'zip' : 'tar.gz'
}

/** Extract `archive` (zip or tar.gz) into `destDir`. */
async function extractArchive(archive: string, kind: 'zip' | 'tar.gz', destDir: string): Promise<void> {
  if (kind === 'zip') {
    await extractZip(archive, { dir: destDir })
    return
  }
  // tar.gz — bsdtar/GNU tar autodetect gzip (`tar -xf`); macOS ships bsdtar,
  // Linux ships GNU tar. Windows never hits this path (its archives are zip).
  await new Promise<void>((resolve, reject) => {
    const child = spawn('tar', ['-xf', archive, '-C', destDir], {
      windowsHide: true
    })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8')
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`tar extraction failed (exit ${code}): ${stderr.slice(-500).trim()}`))
    })
  })
}

export interface AudioRuntimeProgress {
  downloadedBytes: number
  totalBytes: number
  phase?: 'downloading' | 'extracting'
}

const settingsService = createSettingsService()

/**
 * The SELECTED audio runtime version: the user's `settings.audioRuntimeVersion`
 * when it still exists in the config, else the newest release (a stale
 * selection after a config change falls back to the newest — same semantics as
 * the runtime store getter). Undefined when the config carries no releases.
 */
export function selectedAudioVersion(): string | undefined {
  let releases: Record<string, Record<string, string>>
  try {
    releases = loadAudioRuntimeConfig().releases ?? {}
  } catch {
    return undefined
  }
  const sel = settingsService.get().audioRuntimeVersion
  if (sel && releases[sel]) return sel
  return latestAudioVersion()
}

/**
 * The audio runtime version list for the Settings section — semver-descending
 * (`compareAudioVersions`, so `0.9.8-mr3-acemusic` outranks `0.9.8`), each
 * row carrying installed + in-flight download state from the download manager.
 */
export function audioVersions(): AudioRuntimeVersionInfo[] {
  let releases: Record<string, Record<string, string>>
  try {
    releases = loadAudioRuntimeConfig().releases ?? {}
  } catch {
    return []
  }
  return Object.keys(releases)
    .sort((a, b) => compareAudioVersions(b, a))
    .map((version) => {
      const binary = findAudioCliBinary(version)
      const st = getRuntimeState(`${AUDIO_DOWNLOAD_PREFIX}${version}`)
      return {
        version,
        installed: binary !== undefined,
        downloading: st.downloading,
        downloadedBytes: st.progress.downloadedBytes,
        totalBytes: st.progress.totalBytes,
        binary
      }
    })
}

/**
 * Ensure the audiocpp_cli binary is installed for the SELECTED version.
 * Returns the binary path. Binary found → return immediately (one cheap
 * existsSync on every launch). Otherwise downloads ALL archives for the key
 * (+ the `*_dep` cudart companion when published) as ONE cumulative progress
 * stream into the staged tmp dir (`fresh: true` — a lazy retry after a failed
 * extraction must never resume a stale partial), wipes + extracts into the
 * version dir, then deletes the archives and verifies the binary. In-flight
 * state lives in the download manager (the `audio:<version>` namespace), so a
 * second call for an in-flight version joins the same promise instead of
 * starting a duplicate download (the runtime.ts runtimeInflight pattern).
 * Throws on any failure — the caller decides fatality (the init pipeline is
 * non-fatal; the generate path surfaces the error).
 */
export async function ensureAudioRuntime(
  platformKey: string | undefined,
  onProgress?: (p: AudioRuntimeProgress) => void
): Promise<string> {
  const version = selectedAudioVersion()
  if (version) {
    const existing = findAudioCliBinary(version)
    if (existing) return existing
  }
  if (!version) throw new Error('No audio runtime releases configured')
  return downloadAudioRuntime(version, platformKey, onProgress)
}

/**
 * Download + extract one audio runtime version for a platform key. The
 * version-parameterized form of the old `installAudioRuntime()` body:
 * archives `key` + `key_dep` (URL-deduped), staged in data/tmp/audio/,
 * cumulative progress, wipe+extract into data/bin/audio/<version>/, verify
 * the binary, POSIX chmod/quarantine. In-flight downloads of the same version
 * join via the manager map (Pause/Cancel parity with the sd-cli runtime).
 */
export async function downloadAudioRuntime(
  version: string,
  platformKey: string | undefined,
  onProgress?: (p: AudioRuntimeProgress) => void
): Promise<string> {
  if (!platformKey) throw new Error('No audio runtime for this platform')
  const cfg = loadAudioRuntimeConfig()
  const release = cfg.releases[version]
  if (!release) throw new Error(`No audio runtime release ${version} configured`)

  // Join an in-flight download of the same version (the manager's
  // runtimeInflight dedupe — the runtime.ts pattern, audio-namespaced).
  const mapKey = `${AUDIO_DOWNLOAD_PREFIX}${version}`
  const existing = runtimeInflight(mapKey)
  if (existing) {
    await existing
    const binary = findAudioCliBinary(version)
    if (binary) return binary
    throw new Error(`Audio runtime extracted but audiocpp_cli not found for ${version}`)
  }

  // The main archive + the `*_dep` cudart companion (DLL dependencies that
  // must land in the SAME directory — the runtime.ts extraKeys pattern).
  // Defensive guard: a malformed config where `<key>_dep` resolves to the
  // SAME URL as the main archive would download it twice and extract it
  // twice into the same dir — skip the duplicate.
  const targets: { key: string; url: string }[] = [platformKey, `${platformKey}_dep`]
    .map((key) => ({ key, url: release[key] }))
    .filter((t): t is { key: string; url: string } => typeof t.url === 'string' && t.url !== '')
  const seen = new Set<string>()
  const deduped = targets.filter((t) => {
    if (seen.has(t.url)) return false
    seen.add(t.url)
    return true
  })
  if (deduped.length === 0) throw new Error(`No audio runtime build published for ${platformKey}`)

  const handle = trackRuntimeDownload(mapKey, (p) =>
    onProgress?.({ downloadedBytes: p.downloadedBytes, totalBytes: p.totalBytes, phase: p.phase })
  )

  const tmp = tmpRoot()
  const destDir = audioVersionDir(version)

  try {
    // 1. Download all archives into the staged tmp dir (fresh: a lazy retry
    //    must never resume a stale partial).
    mkdirSync(tmp, { recursive: true })
    const sizes: number[] = []
    for (const t of deduped) sizes.push(await headSizeOf(t.url))
    const grandTotal = sizes.reduce((a, b) => a + b, 0) || 0
    let done = 0
    const archives: { path: string; kind: 'zip' | 'tar.gz' }[] = []
    for (let i = 0; i < deduped.length; i++) {
      const t = deduped[i]
      const kind = archiveKind(t.url)
      const archivePath = join(tmp, `audio-${version}-${t.key}.${kind === 'zip' ? 'zip' : 'tar.gz'}`)
      const signal = handle.signalFor(t.url)
      await downloadFile(t.url, archivePath, {
        fresh: true,
        signal,
        onProgress: (downloadedBytes, totalBytes) => {
          // Cumulative progress across the (up to two) archives: the bytes of
          // the finished archives plus the current one's position within its
          // own reported total (the per-archive total may differ from the
          // pre-computed HEAD size, so scale by the reported total when it is
          // known — otherwise fall back to the HEAD estimate proportionally).
          const slot = sizes[i] || totalBytes || 0
          const scaled = totalBytes > 0 ? Math.round((slot * downloadedBytes) / totalBytes) : downloadedBytes
          handle.report({ downloadedBytes: done + scaled, totalBytes: grandTotal, phase: 'downloading' })
        }
      })
      done += sizes[i] || 0
      archives.push({ path: archivePath, kind })
    }

    // 2. Wipe + extract into a clean version dir (a kill mid-extraction cannot
    //    leave a partial tree behind — the next attempt starts over). All
    //    archives land in the SAME directory (the cudart DLLs sit next to the
    //    binaries they support). Extraction progress is reported as the final
    //    100% with the `extracting` phase (mirrors the runtime service shape).
    handle.report({ downloadedBytes: grandTotal, totalBytes: grandTotal, phase: 'extracting' })
    onProgress?.({ downloadedBytes: grandTotal, totalBytes: grandTotal, phase: 'extracting' })
    mkdirSync(destDir, { recursive: true })
    rmSync(destDir, { recursive: true, force: true })
    mkdirSync(destDir, { recursive: true })
    for (const a of archives) {
      await extractArchive(a.path, a.kind, destDir)
    }

    // 3. Verify the binary (mirrors nest a versioned folder — the bounded
    //    recursive search covers that; no move needed, the dir IS the install).
    const binary = findBinaryIn(destDir, 0)
    if (!binary) throw new Error(`Audio runtime extracted but audiocpp_cli not found in ${destDir}`)

    // 4. POSIX: make it executable. macOS: best-effort quarantine removal so
    //    Gatekeeper does not block the first spawn (ignore failure). The whole
    //    extracted tree is chmod'd — archives may carry helper dylibs that
    //    also need the exec bit preserved (defensive for zip extracts that
    //    drop permissions).
    if (process.platform !== 'win32') {
      chmodTree(destDir)
      if (process.platform === 'darwin') {
        try {
          spawn('xattr', ['-d', 'com.apple.quarantine', binary], { windowsHide: true })
        } catch {
          /* best-effort */
        }
      }
    }
    handle.finish(true)
    return binary
  } catch (err) {
    handle.finish(false)
    throw err
  } finally {
    // 5. Cleanup: the staged archives are always removed, even when extraction
    //    failed (the next attempt re-downloads; the version dir is wiped first
    //    on every attempt so no partial tree survives either way).
    for (const a of archives) rmSync(a.path, { force: true })
  }
}

/** HEAD the archive URL for its Content-Length (best-effort; 0 on failure). */
async function headSizeOf(url: string): Promise<number> {
  try {
    const res = await fetch(url, { method: 'HEAD' })
    const len = res.headers.get('content-length')
    return len ? Number(len) || 0 : 0
  } catch {
    return 0
  }
}

/** chmod 0o755 every file in the tree (best-effort, failures ignored). */
function chmodTree(dir: string): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    const p = join(dir, name)
    try {
      if (statSync(p).isDirectory()) chmodTree(p)
      else chmodSync(p, 0o755)
    } catch {
      /* best-effort */
    }
  }
}

/** Shape returned by `audioStatus()` — the Settings row + generate gating data. */
export interface AudioRuntimeStatus {
  version?: string
  installed: boolean
  platformKey?: string
  binary?: string
}

/**
 * The audio runtime status for a platform key: the SELECTED release key
 * (`settings.audioRuntimeVersion` ?? newest, clamped to a version present in
 * the config), whether the audiocpp_cli binary is installed, and the resolved
 * binary path when it is. `platformKey` undefined → `installed: false` with
 * no version (the platform has no audio.cpp runtime — the music feature
 * reports that).
 */
export function audioStatus(platformKey?: string): AudioRuntimeStatus {
  const version = selectedAudioVersion()
  const binary = version ? findAudioCliBinary(version) : undefined
  return {
    version: platformKey ? version : undefined,
    installed: !!binary,
    platformKey,
    binary
  }
}