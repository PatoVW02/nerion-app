import type { ScanEventV1, ScanSummaryV1 } from '../shared/contracts'
import { scanDirectoryIndexedStreaming } from './indexed-scanner'
import { hasResidentScanIndex } from './scan-index'

// The first root streams directly. Hold only a bounded window for later
// roots so completion order never changes which hard link owns the bytes.
const MAX_WAITING_ROWS = 80 * 1024
const MAX_WAITING_CHARS = 16 * 1024 * 1024
const DRAIN_CHUNK = 1024

interface Root {
  index: number
  waiting: ScanEventV1[]
  position: number
  chars: number
  cancel?: () => void
  resume?: () => void
  summary?: ScanSummaryV1
}

export function scanRootsInOrder(
  paths: string[],
  scanId: string,
  workers: 1 | 2,
  receive: (index: number, event: ScanEventV1) => void,
  complete: (index: number, summary: ScanSummaryV1) => void,
  finish: () => void,
): () => void {
  // No second reader or queues for a single folder or a full-disk scan.
  if (paths.length === 1) {
    let cancelled = false
    const cancel = scanDirectoryIndexedStreaming(paths[0],
      { scanId, rootId: 'root-0', profile: 'interactive' },
      event => { if (!cancelled) receive(0, event) },
      ({ summary }) => {
        if (cancelled) return
        complete(0, summary)
        finish()
      },
    )
    return () => { cancelled = true; cancel() }
  }

  // Replays run on the same JS thread. Buffering a second in-memory
  // folder adds work and memory without overlapping any disk reads.
  const limit = workers === 2 && !paths.every(hasResidentScanIndex) ? 2 : 1
  const roots: Root[] = []
  let next = 0
  let active = 0
  let stopped = false
  let waiting = 0
  let chars = 0
  let scheduled: ReturnType<typeof setImmediate> | undefined
  const full = () => waiting >= MAX_WAITING_ROWS || chars >= MAX_WAITING_CHARS

  function start(root: Root) {
    active++
    root.cancel = scanDirectoryIndexedStreaming(paths[root.index], {
      scanId, rootId: 'root-' + root.index, profile: 'interactive',
      waitForRoom: () => {
        if (stopped || !full() || (roots[0] === root && !root.waiting.length)) return
        return new Promise<void>(resolve => { root.resume = resolve })
      },
    }, event => {
      if (stopped || root.summary) return
      if (root === roots[0] && !root.waiting.length) {
        receive(root.index, event)
        return
      }
      const length = event.event === 'entry' ? event.path.length
        : event.event === 'issue' ? event.issue.path.length + event.issue.message.length : 0
      root.waiting.push(event)
      root.chars += length
      chars += length
      waiting++
    }, ({ summary }) => {
      if (stopped || root.summary) return
      root.summary = summary
      active--
      schedule()
    })
  }

  function schedule() {
    if (!stopped && !scheduled) scheduled = setImmediate(pump)
  }

  function pump() {
    scheduled = undefined
    if (stopped) return
    // Only the head can publish rows. Drain in chunks so a large queued
    // folder does not block Cancel or navigation in the main process.
    while (roots.length) {
      const root = roots[0]
      const end = Math.min(root.position + DRAIN_CHUNK, root.waiting.length)
      while (root.position < end) receive(root.index, root.waiting[root.position++])
      if (root.position < root.waiting.length) {
        schedule()
        return
      }
      chars -= root.chars
      waiting -= root.waiting.length
      root.chars = 0
      root.position = 0
      root.waiting.length = 0
      root.resume?.()
      root.resume = undefined
      if (!root.summary) break
      complete(root.index, root.summary)
      roots.shift()
    }
    while (active < limit && next < paths.length && !full()) {
      const root: Root = { index: next++, waiting: [], position: 0, chars: 0 }
      roots.push(root)
      start(root)
    }
    if (!roots.length) {
      stopped = true
      finish()
    }
  }

  pump()
  return () => {
    stopped = true
    if (scheduled) clearImmediate(scheduled)
    for (const root of roots) {
      if (!root.summary) root.cancel?.()
      root.resume?.()
      root.waiting.length = 0
    }
    roots.length = 0
  }
}
