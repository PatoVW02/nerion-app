import { describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'
import type { ScanEventV1, ScanSummaryV1 } from '../shared/contracts'
import type { ScanCompletion, ScanOptions } from './scanner'

const state = vi.hoisted(() => ({
  lookup: vi.fn(async () => null),
  guard: vi.fn(),
  commit: vi.fn(),
  dispose: vi.fn(),
  emit: null as ((event: ScanEventV1) => void) | null,
  done: null as ((completion: ScanCompletion) => void) | null,
}))
vi.mock('./scan-index', async importOriginal => ({
  ...await importOriginal<typeof import('./scan-index')>(),
  getVerifiedScanIndex: state.lookup,
  beginScanMutationGuard: state.guard,
  commitVerifiedScanIndex: state.commit,
}))
vi.mock('./scan-performance', () => ({ recordLocalScanMetric: vi.fn() }))
vi.mock('./scanner', () => ({
  scanDirectoryStreaming: (_root: string, _options: ScanOptions, emit: typeof state.emit, done: typeof state.done) => {
    state.emit = emit
    state.done = done
    return () => {}
  },
}))

import { scanDirectoryIndexedStreaming } from './indexed-scanner'

describe('index capture', () => {
  it('does not start index reads or recursive watchers at a volume root', async () => {
    const root = path.parse(process.cwd()).root
    const stop = scanDirectoryIndexedStreaming(root, { scanId: 'test', rootId: 'r' }, vi.fn(), vi.fn())
    await Promise.resolve()
    expect(state.emit).toBeTypeOf('function')
    expect(state.lookup).not.toHaveBeenCalled()
    expect(state.guard).not.toHaveBeenCalled()
    stop()
  })

  it('drops the index on the first issue and still delivers remaining entries', async () => {
    state.guard.mockReturnValue({ isStable: () => true, dispose: state.dispose })
    const base = { protocolVersion: 1, scanId: 'test', rootId: 'r' } as const
    const receive = vi.fn()
    scanDirectoryIndexedStreaming(process.cwd(), base, receive, vi.fn())
    await Promise.resolve()
    state.emit!({ ...base, event: 'issue', issue: { path: 'a', code: 'permission-denied', message: 'denied' } })
    expect(state.dispose).toHaveBeenCalledTimes(1)
    state.emit!({ ...base, event: 'entry', name: 'file', path: 'b/file', allocatedBytes: 4, sizeKB: 1,
      isDir: false, device: null, inode: null, hardlinkDuplicate: false })
    const summary: ScanSummaryV1 = {
      ...base, event: 'summary', complete: false, cancelled: false, entryCount: 1, issueCount: 1,
      rootsCompleted: 1, rootsRequested: 1, fatalError: null, securityAnalysis: 'disabled', suspiciousCount: 0,
    }
    state.done!({ summary })
    expect(receive).toHaveBeenCalledTimes(2)
    expect(state.dispose).toHaveBeenCalledTimes(1)
    expect(state.commit).not.toHaveBeenCalled()
  })
})
