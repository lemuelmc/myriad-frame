/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { app } from 'electron'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { Session, SessionExportResult, SessionInputs } from '@shared/types'
import { dataRoot } from './data'
import { safeModelName } from './modelname'

/** One copied file in the manifest: original absolute path → bundle-relative path. */
export interface SessionExportManifestFile {
  originalPath: string
  exportedPath: string
}

/** A file that failed to copy (locked, permissions) — distinct from missing. */
export interface SessionExportManifestFailed {
  path: string
  reason: string
}

export interface SessionExportService {
  /**
   * Export a session bundle into `destDir/<sanitized-session-name>/`:
   * session.json (verbatim), files/ (data-root-relative mirror of the whole
   * output dir + every referenced file under dataRoot()), and manifest.json.
   * Best-effort: individual copy failures land in skippedFailed; a hard
   * failure (e.g. unwritable dest) throws.
   */
  exportSession: (id: string, destDir: string) => SessionExportResult
}

/** Areas under dataRoot() that are NEVER exported even if path-referenced. */
const EXCLUDED_AREAS = ['models', 'runtime', 'bin', 'cache'] as const

/**
 * Derive the export folder name from a session name. Session names may
 * contain '/' and other separators (display-only, like SessionFolder names),
 * so the name is sanitized BEFORE safeModelName's reject-set check:
 * separators → '-', control chars stripped, trailing dots/spaces trimmed,
 * then the safeModelName hygiene applies (reserved device names, ':', etc.).
 * An empty or fully-hostile result falls back to `session-<id>`.
 */
function sanitizeFolderName(name: string, sessionId: string): string {
  const fallback = `session-${sessionId}`
  let candidate = name
    .replace(/[/\\:*?"<>|]/g, '-')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
  if (candidate === '' || candidate === '.' || candidate === '..') return fallback
  return safeModelName(candidate) ?? fallback
}

export function createSessionExportService(): SessionExportService {
  function exportSession(id: string, destDir: string): SessionExportResult {
    const sessionPath = join(dataRoot(), 'sessions', `${id}.json`)
    if (!existsSync(sessionPath)) throw new Error(`Session not found: ${id}`)
    // Verbatim read — session.json is copied byte-identical (no path rewriting).
    const session: Session = JSON.parse(readFileSync(sessionPath, 'utf8')) as Session

    const root = resolve(dataRoot())
    const rootLower = root.toLowerCase()
    const bundleDir = join(destDir, sanitizeFolderName(session.name, session.id))
    mkdirSync(bundleDir, { recursive: true })

    // 1. The session JSON, verbatim.
    copyFileSync(sessionPath, join(bundleDir, 'session.json'))

    const filesRoot = join(bundleDir, 'files')
    const files: SessionExportManifestFile[] = []
    const skippedMissing: string[] = []
    const skippedFailed: { path: string; reason: string }[] = []
    const skippedExternal: string[] = []
    const skippedExcluded: string[] = []
    /** Dedup set of resolved source absolute paths (lower-cased for Windows). */
    const seen = new Set<string>()
    let copiedCount = 0

    /** data-root-relative slash path (e.g. output/<id>/img.png). */
    const relOf = (abs: string): string => abs.slice(root.length).replace(/\\/g, '/').replace(/^\//, '')

    /** Record a successfully copied file (manifest entry + dedup + counter). */
    const record = (abs: string): void => {
      files.push({ originalPath: abs, exportedPath: `files/${relOf(abs)}` })
      seen.add(abs.toLowerCase())
      copiedCount++
    }

    /** Recursively copy a directory, SKIPPING symlinked entries (a link must
     *  never pull a target from outside dataRoot(), nor dangle in files/). */
    const copyDir = (src: string, dest: string): void => {
      mkdirSync(dest, { recursive: true })
      for (const entry of readdirSync(src, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue
        const srcPath = join(src, entry.name)
        if (entry.isDirectory()) {
          copyDir(srcPath, join(dest, entry.name))
        } else {
          copyFileSync(srcPath, join(dest, entry.name))
          record(srcPath)
        }
      }
    }

    // 2. The whole generated-output dir FIRST — its walked file list pre-seeds
    //    the dedup set so a later reference to an output file never double-copies.
    const outDir = join(root, 'output', session.id)
    if (existsSync(outDir) && !lstatSync(outDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      copyDir(outDir, join(filesRoot, 'output', session.id))
    }

    // 3. Collect referenced path fields: messages + generation records (+ their
    //    sessionInputs snapshots) + the session's own inputs (picked-but-
    //    ungenerated state). Model `name`/`provider` fields are basenames, not
    //    paths — never collected.
    const candidates: string[] = []
    const push = (v: unknown): void => {
      if (typeof v === 'string' && v.trim() !== '') candidates.push(v)
    }
    const pushAll = (arr: unknown): void => {
      if (Array.isArray(arr)) for (const v of arr) push(v)
    }
    const collectInputs = (si: SessionInputs): void => {
      push(si.abcFilePath)
      push(si.semanticPrefixFilePath)
      push(si.narNoiseFilePath)
      push(si.artifactsDir)
      push(si.musicAudioInput)
      push(si.musicAudioReference)
      push(si.musicLora?.path)
      push(si.ipAdapter?.image)
      push(si.controlNet?.image)
      push(si.lora?.dir)
    }
    for (const m of session.messages ?? []) {
      push(m.image?.path)
      pushAll(m.refs)
      push(m.audioPath)
      pushAll(m.audioReferencePaths)
      push(m.controlVideoPath)
      push(m.endImagePath)
      pushAll(m.videoReferencePaths)
      push(m.videoInputPath)
      push(m.abcPath)
      push(m.semanticPath)
      const g = m.generation
      if (g) {
        push(g.maskPath)
        push(g.initImagePath)
        push(g.paintImagePath)
        push(g.previousImagePath)
        push(g.ipAdapter?.image)
        push(g.controlNet?.image)
        push(g.audioInputPath)
        push(g.audioReferencePath)
        push(g.abcFilePath)
        push(g.semanticPrefixFilePath)
        push(g.narNoiseFilePath)
        push(g.artifactsDir)
        push(g.arLora ?? undefined)
        push(g.narLora ?? undefined)
        pushAll(g.referencePaths)
        pushAll(g.inputImagePaths)
        push(g.audioPath)
        pushAll(g.audioReferencePaths)
        push(g.controlVideoPath)
        push(g.endImagePath)
        pushAll(g.videoReferencePaths)
        push(g.videoInputPath)
        // The record's sessionInputs snapshot can hold picked paths that never
        // reached a message — walk it with the SAME field list.
        if (g.sessionInputs) collectInputs(g.sessionInputs)
      }
    }
    if (session.inputs) collectInputs(session.inputs)

    // 4. Per-candidate classification + copy (best-effort).
    for (const p of candidates) {
      // Resolve against dataRoot() so relative candidates are contained-checked
      // too; a resolved path outside the root counts as external.
      const abs = resolve(root, p)
      const absLower = abs.toLowerCase()
      if (!absLower.startsWith(rootLower + sep.toLowerCase()) && absLower !== rootLower) {
        skippedExternal.push(abs)
        continue
      }
      // Hard-guard: excluded areas (models/runtime/bin/cache) never export,
      // even if referenced (e.g. yue2 arLora/narLora adapter weights).
      let excluded = false
      for (const area of EXCLUDED_AREAS) {
        if (absLower.startsWith(join(root, area).toLowerCase() + sep.toLowerCase())) {
          skippedExcluded.push(abs)
          excluded = true
          break
        }
      }
      if (excluded) continue
      if (seen.has(absLower)) continue // dedup
      const st = lstatSync(abs, { throwIfNoEntry: false })
      if (!st) {
        skippedMissing.push(abs)
        continue
      }
      if (st.isSymbolicLink()) {
        skippedExternal.push(abs)
        continue
      }
      try {
        if (st.isDirectory()) {
          copyDir(abs, join(filesRoot, relOf(abs)))
        } else {
          const dest = join(filesRoot, relOf(abs))
          mkdirSync(dirname(dest), { recursive: true })
          copyFileSync(abs, dest)
          record(abs)
        }
      } catch (err) {
        skippedFailed.push({ path: abs, reason: (err as Error).message })
      }
    }

    // 5. Manifest — always written last; the ONLY rewritten artifact.
    const manifest = {
      exportedAt: Date.now(),
      appVersion: app.getVersion(),
      sessionId: session.id,
      sessionName: session.name,
      files,
      skippedMissing,
      skippedFailed,
      skippedExternal,
      skippedExcluded
    }
    const manifestPath = join(bundleDir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')

    return { dir: bundleDir, copiedCount, manifestPath }
  }

  return { exportSession }
}