import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScanEntryV1 } from '../shared/contracts'
import { ScanTree } from '../renderer/utils/scan-tree'
import { compactScanBatch, createBufferedEventSender } from './scan-event-buffer'

afterEach(() => vi.useRealTimers())

describe('scan event buffering', () => {
  it('flushes at the batch limit and preserves event order', () => {
    const deliver = vi.fn()
    const sender = createBufferedEventSender(deliver, { maxBatchSize: 3, delayMs: 100 })
    sender.enqueue(1)
    sender.enqueue(2)
    sender.enqueue(3)
    expect(deliver).toHaveBeenCalledWith([1, 2, 3])
  })

  it('flushes a small batch after the delay', () => {
    vi.useFakeTimers()
    const deliver = vi.fn()
    const sender = createBufferedEventSender(deliver, { delayMs: 50 })
    sender.enqueue('entry')
    vi.advanceTimersByTime(49)
    expect(deliver).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(deliver).toHaveBeenCalledWith(['entry'])
  })

  it('drops pending stale events when disposed after cancellation', () => {
    vi.useFakeTimers()
    const deliver = vi.fn()
    const sender = createBufferedEventSender(deliver)
    sender.enqueue('stale')
    sender.dispose()
    vi.runAllTimers()
    expect(deliver).not.toHaveBeenCalled()
  })
})

describe('compact scan batches', () => {
  it('round trips native paths with shared folders, different batches and stale display names', () => {
    const entry = (path: string): ScanEntryV1 => ({
      event: 'entry', protocolVersion: 1, scanId: 'test', rootId: 'r',
      path, name: 'stale', allocatedBytes: 4096, sizeKB: 4, device: null,
      inode: null, hardlinkDuplicate: false, isDir: false,
    })
    const paths = ['/a/one', '/a/two', '/a/a\\b', '/a/mañana', 'C:\\Folder\\File.txt', '\\\\NAS\\Share\\Example', '/file']
    const first = compactScanBatch('test', paths.slice(0, 3).map(entry))
    const next = compactScanBatch('test', paths.slice(3).map(entry))
    expect(first.events[0]).toEqual(['one', 4, false, false, '/a/'])
    expect(first.events[1]).toEqual(['two', 4, false, false])
    expect(next.events[0]).toEqual(['mañana', 4, false, false, '/a/'])
    const tree = new ScanTree()
    for (const row of [...first.events, ...next.events]) if (Array.isArray(row)) tree.add(row)
    expect([...tree.finish().values()].flat().map(e => e.path)).toEqual(paths)
    const standalone = new ScanTree()
    for (const row of next.events) if (Array.isArray(row)) standalone.add(row)
    expect(standalone.get('/a')?.[0].path).toBe('/a/mañana')
  })
})
