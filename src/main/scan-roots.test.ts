import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScanEntryV1, ScanEventV1, ScanSummaryV1 } from '../shared/contracts'
import type { ScanCompletion, ScanOptions } from './scanner'
import { crossRootAccounting } from './scan-hardlinks'
import * as scanIndex from './scan-index'
import { scanRootsInOrder } from './scan-roots'

const jobs = vi.hoisted(() => [] as {
  path: string
  options: ScanOptions
  emit: (event: ScanEventV1) => void
  end: (completion: ScanCompletion) => void
  cancel: ReturnType<typeof vi.fn>
}[])
vi.mock('./indexed-scanner', () => ({
  scanDirectoryIndexedStreaming(path: string, options: ScanOptions,
    emit: typeof jobs[number]['emit'], end: typeof jobs[number]['end']) {
    const cancel = vi.fn()
    jobs.push({ path, options, emit, end, cancel })
    return cancel
  },
}))

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const base = { protocolVersion: 1, scanId: 's', rootId: 'r' } as const
function entry(path: string, isDir = false): ScanEntryV1 {
  return { ...base, event: 'entry', name: path.split('/').at(-1)!, path,
    isDir, device: isDir ? null : '3', inode: isDir ? null : '64', hardlinkDuplicate: false,
    allocatedBytes: isDir ? 12288 : 4096, sizeKB: isDir ? 12 : 4 }
}
function end(i: number, failure = false) {
  const summary: ScanSummaryV1 = {
    ...base, event: 'summary', complete: !failure, cancelled: false, rootId: 'root-' + i,
    entryCount: failure ? 0 : 1, issueCount: 0, rootsCompleted: 1, rootsRequested: 1,
    fatalError: failure ? 'missing' : null, securityAnalysis: 'disabled', suspiciousCount: 0,
  }
  jobs[i].end({ summary })
}

beforeEach(() => { jobs.length = 0 })

describe('ordered Quick Scan', () => {
  it('limits concurrent roots and preserves link ownership, permissions, issue order and failed roots', async () => {
    const roots = ['/first', '/later', '/failed', '/last']
    const seen = new Set<string>()
    const apply = roots.map(root => crossRootAccounting(root, 'macos', seen))
    const result: unknown[] = []
    const finish = vi.fn()
    scanRootsInOrder(roots, 's', 2, (i, event) => {
      result.push(event.event === 'entry' ? apply[i](event) : event)
    }, (i, s) => result.push([i, s.fatalError]), finish)
    expect(jobs.map(j => j.path)).toEqual(roots.slice(0, 2))
    const later = { ...entry('/later/nested/b'), locked: true }
    const issue = { ...base, event: 'issue', issue: { path: '/later/protected', code: 'permission-denied', message: 'locked' } } as const
    jobs[1].emit(later)
    jobs[1].emit(issue)
    jobs[1].emit(entry('/later/nested', true))
    end(1)
    await tick()
    expect(jobs).toHaveLength(3)
    expect(result).toEqual([])
    end(2, true)
    await tick()
    expect(jobs[3].options.rootId).toBe('root-3')
    const first = entry('/first/a')
    jobs[0].emit(first)
    expect(result).toEqual([first])
    end(0)
    await tick()
    expect(result).toEqual([
      first, [0, null], { ...later, sizeKB: 0, allocatedBytes: 0, hardlinkDuplicate: true },
      issue, { ...entry('/later/nested', true), allocatedBytes: 8192, sizeKB: 8 }, [1, null], [2, 'missing'],
    ])
    expect(later.sizeKB).toBe(4)
    expect(finish).not.toHaveBeenCalled()
    end(3)
    await tick()
    expect(result.at(-1)).toEqual([3, null])
    expect(finish).toHaveBeenCalledOnce()
  })

  it('lets the first root keep streaming while a later root waits, then drains without dropping or duplicating rows', async () => {
    const finish = vi.fn()
    let count = 0
    scanRootsInOrder(['/a', '/b'], 's', 2, () => count++, vi.fn(), finish)
    const item = entry('/b/' + 'x'.repeat(900))
    let waiting: Promise<void> | undefined
    let sent = 0
    while (!waiting && sent < 25000) {
      jobs[1].emit(item)
      sent++
      waiting = jobs[1].options.waitForRoom?.()
    }
    expect(waiting).toBeDefined()
    expect(jobs[0].options.waitForRoom?.()).toBeUndefined()
    jobs[0].emit(entry('/a/file'))
    end(0)
    await tick()
    expect(count).toBeGreaterThan(1)
    expect(count).toBeLessThan(sent)
    await waiting
    expect(count).toBe(sent + 1)
    jobs[1].emit(item)
    end(1)
    await tick()
    expect(count).toBe(sent + 2)
    expect(finish).toHaveBeenCalledOnce()
  })

  it('cancels both readers and drops queued and late results', async () => {
    const receive = vi.fn(), complete = vi.fn(), finish = vi.fn()
    const stop = scanRootsInOrder(['/a', '/b', '/c'], 's', 2, receive, complete, finish)
    const item = entry('/b/file')
    for (let i = 0; i < 80 * 1024; i++) jobs[1].emit(item)
    const waiting = jobs[1].options.waitForRoom?.()
    expect(waiting).toBeDefined()
    stop()
    await waiting
    jobs[0].emit(item)
    end(1)
    end(0)
    await tick()
    expect(jobs).toHaveLength(2)
    for (const job of jobs) expect(job.cancel).toHaveBeenCalledOnce()
    expect(receive).not.toHaveBeenCalled()
    expect(complete).not.toHaveBeenCalled()
    expect(finish).not.toHaveBeenCalled()
  })

  it('streams a single folder without ordering buffers or a second worker', () => {
    const receive = vi.fn(), complete = vi.fn(), finish = vi.fn()
    scanRootsInOrder(['/a'], 's', 2, receive, complete, finish)
    expect(jobs).toHaveLength(1)
    expect(jobs[0].options.waitForRoom).toBeUndefined()
    const row = entry('/a/item')
    jobs[0].emit(row)
    expect(receive).toHaveBeenCalledWith(0, row)
    end(0)
    expect(complete).toHaveBeenCalledOnce()
    expect(finish).toHaveBeenCalledOnce()
  })

  it('avoids buffering when all selected folders can replay from memory', async () => {
    const hint = vi.spyOn(scanIndex, 'hasResidentScanIndex').mockReturnValue(true)
    try {
      const finish = vi.fn()
      scanRootsInOrder(['/a', '/b'], 's', 2, vi.fn(), vi.fn(), finish)
      expect(jobs).toHaveLength(1)
      end(0)
      await tick()
      expect(jobs).toHaveLength(2)
      end(1)
      await tick()
      expect(finish).toHaveBeenCalledOnce()
    } finally {
      hint.mockRestore()
    }
  })

  it('retains serial scheduling with one worker', async () => {
    const receive = vi.fn(), finish = vi.fn()
    scanRootsInOrder(['/a', '/b'], 's', 1, receive, vi.fn(), finish)
    expect(jobs).toHaveLength(1)
    const row = entry('/a/original')
    jobs[0].emit(row)
    expect(receive).toHaveBeenCalledWith(0, row)
    end(0)
    await tick()
    expect(jobs).toHaveLength(2)
    end(1)
    await tick()
    expect(finish).toHaveBeenCalledOnce()
  })
})
