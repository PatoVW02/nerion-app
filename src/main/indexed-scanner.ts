import * as path from 'node:path'
import { performance } from 'node:perf_hooks'
import { SCAN_PROTOCOL_VERSION, type ScanEventV1, type ScanSummaryV1 } from '../shared/contracts'
import {
  beginScanMutationGuard, commitVerifiedScanIndex, createIndexEncoder, getVerifiedScanIndex,
  replayIndexEntry, type IndexEntry,
} from './scan-index'
import { recordLocalScanMetric } from './scan-performance'
import { scanDirectoryStreaming as scanFilesystemStreaming, type ScanCompletion, type ScanOptions } from './scanner'

const REPLAY_CHUNK_SIZE = 1_024
const MAX_CAPTURED_INDEX_ENTRIES = 250_000

function cancelledSummary(options: ScanOptions, entryCount: number, durationMs: number): ScanSummaryV1 {
  return {
    protocolVersion: SCAN_PROTOCOL_VERSION,
    event: 'summary',
    scanId: options.scanId,
    rootId: options.rootId,
    complete: false,
    cancelled: true,
    entryCount,
    issueCount: 0,
    rootsCompleted: 0,
    rootsRequested: 1,
    fatalError: null,
    securityAnalysis: 'disabled',
    suspiciousCount: 0,
    source: 'index',
    durationMs,
    journalId: null,
  }
}

/**
 * Reuses a persisted index only after OS change tracking proves that the root
 * has not changed. Any uncertainty takes the ordinary filesystem path.
 */
export function scanDirectoryIndexedStreaming(
  dirPath: string,
  options: ScanOptions,
  onEvent: (event: ScanEventV1) => void,
  onDone: (completion: ScanCompletion) => void,
): () => void {
  const startedAt = performance.now()
  const profile = options.profile ?? 'interactive'
  let cancelled = false
  let completed = false
  let rawCancel: (() => void) | null = null

  const finish = (summary: ScanSummaryV1) => {
    if (completed) return
    completed = true
    recordLocalScanMetric(profile, summary)
    onDone({ summary })
  }

  // Volume roots change continuously and normally exceed the index limit.
  // Avoid a second copy of their entries and another recursive watcher.
  const absolute = path.resolve(dirPath)
  const indexable = path.parse(absolute).root !== absolute
  const runFilesystemScan = () => {
    let mutationGuard = indexable ? beginScanMutationGuard(dirPath) : null
    const encode = indexable ? createIndexEncoder() : null
    let captured: IndexEntry[] | null = indexable ? [] : null
    const discard = () => {
      mutationGuard?.dispose()
      mutationGuard = null
      captured = null
    }
    rawCancel = scanFilesystemStreaming(
      dirPath,
      options,
      (event) => {
        if (captured && encode) {
          if (cancelled || event.event === 'issue') discard()
          else if (event.event === 'entry') {
            if (captured.length < MAX_CAPTURED_INDEX_ENTRIES) captured.push(encode(event))
            else discard()
          }
        }
        onEvent(event)
      },
      ({ summary }) => {
        rawCancel = null
        const stableWithoutJournal = mutationGuard?.isStable()
        mutationGuard?.dispose()
        const finalSummary: ScanSummaryV1 = {
          ...summary,
          source: 'filesystem',
          durationMs: performance.now() - startedAt,
        }
        if (captured && !cancelled
            && captured.length === finalSummary.entryCount
            && finalSummary.complete
            && !finalSummary.cancelled
            && finalSummary.issueCount === 0
            && !finalSummary.fatalError
            && (typeof finalSummary.journalId === 'string' || stableWithoutJournal)) {
          void commitVerifiedScanIndex(dirPath, captured, finalSummary.journalId ?? null, finalSummary.latestChange)
        }
        finish(finalSummary)
      },
    )
  }

  const lookup = indexable ? getVerifiedScanIndex(dirPath) : Promise.resolve(null)
  void lookup.then(async (snapshot) => {
    if (cancelled) {
      finish(cancelledSummary(options, 0, performance.now() - startedAt))
      return
    }
    if (!snapshot) {
      runFilesystemScan()
      return
    }

    const { entries: cachedEntries, latestChange } = snapshot
    let emitted = 0
    for (let offset = 0; offset < cachedEntries.length; offset += REPLAY_CHUNK_SIZE) {
      if (cancelled) {
        finish(cancelledSummary(options, emitted, performance.now() - startedAt))
        return
      }
      const end = Math.min(cachedEntries.length, offset + REPLAY_CHUNK_SIZE)
      for (let index = offset; index < end; index += 1) {
        onEvent(replayIndexEntry(cachedEntries[index], options.scanId, options.rootId))
        emitted += 1
      }
      const ready = options.waitForRoom?.()
      if (ready) await ready
      else await new Promise<void>((resolve) => setImmediate(resolve))
    }

    if (cancelled) {
      finish(cancelledSummary(options, emitted, performance.now() - startedAt))
      return
    }
    finish({
      protocolVersion: SCAN_PROTOCOL_VERSION,
      event: 'summary',
      scanId: options.scanId,
      rootId: options.rootId,
      complete: true,
      cancelled: false,
      entryCount: emitted,
      latestChange,
      issueCount: 0,
      rootsCompleted: 1,
      rootsRequested: 1,
      fatalError: null,
      securityAnalysis: 'disabled',
      suspiciousCount: 0,
      source: 'index',
      durationMs: performance.now() - startedAt,
      journalId: null,
    })
  }).catch(() => {
    if (cancelled) finish(cancelledSummary(options, 0, performance.now() - startedAt))
    else runFilesystemScan()
  })

  return () => {
    cancelled = true
    rawCancel?.()
  }
}
