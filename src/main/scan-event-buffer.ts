import type { ScanBatch, ScanBatchItem, ScanEventV1, ScanRow } from '../shared/contracts'

// Every batch is self-contained, including after cancellation or a timed flush.
// Derive both strings from the original native path so a stale cached display
// name can never redirect a selection to another file.
export function compactScanBatch(scanId: string, events: ScanEventV1[]): ScanBatch {
  let previous: string | undefined
  const rows = events.map((event): ScanBatchItem => {
    if (event.event !== 'entry') return event
    const { path, sizeKB, isDir, hardlinkDuplicate } = event
    const cut = 1 + (path.startsWith('/') && !path.startsWith('//')
      ? path.lastIndexOf('/')
      : Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))
    const prefix = path.slice(0, cut)
    const name = path.slice(cut)
    const row: ScanRow = [name, sizeKB, isDir, hardlinkDuplicate]
    if (prefix !== previous || event.latestChange !== undefined) row.push(prefix !== previous ? prefix : undefined)
    if (isDir && event.latestChange !== undefined) row.push(event.latestChange)
    previous = prefix
    return row
  })
  return { scanId, events: rows }
}

export interface BufferedEventSender<T> {
  enqueue: (event: T) => void
  flush: () => void
  dispose: (flushPending?: boolean) => void
}

/** Reduces renderer IPC pressure without changing the public scan-event contract. */
export function createBufferedEventSender<T>(
  deliver: (events: T[]) => void,
  options: { maxBatchSize?: number; delayMs?: number } = {},
): BufferedEventSender<T> {
  const maxBatchSize = options.maxBatchSize ?? 256
  const delayMs = options.delayMs ?? 50
  let pending: T[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (disposed || pending.length === 0) return
    const batch = pending
    pending = []
    deliver(batch)
  }

  return {
    enqueue(event) {
      if (disposed) return
      pending.push(event)
      if (pending.length >= maxBatchSize) {
        flush()
      } else if (!timer) {
        timer = setTimeout(flush, delayMs)
      }
    },
    flush,
    dispose(flushPending = false) {
      if (flushPending) flush()
      disposed = true
      if (timer) clearTimeout(timer)
      timer = null
      pending = []
    },
  }
}
