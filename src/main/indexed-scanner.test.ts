import { afterEach, describe, expect, it, vi } from 'vitest'
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { ScanEventV1, ScanSummaryV1 } from '../shared/contracts'
import type { AppPlatform } from '../shared/platform'

vi.mock('./platform', () => ({
  getAppPlatform: () => process.platform === 'win32' ? 'windows' : 'macos',
  resolveScannerBinaryPath: () => null,
}))
vi.mock('./scan-performance', () => ({ recordLocalScanMetric: vi.fn() }))

import { clearScanIndexes, configureScanIndex, getVerifiedScanIndex, invalidateScanIndexesForPaths } from './scan-index'
import { scanDirectoryIndexedStreaming } from './indexed-scanner'
import { scanRootsInOrder } from './scan-roots'
import { crossRootAccounting } from './scan-hardlinks'

let fixtureDirectory: string | null = null
const hostPlatform: AppPlatform = process.platform === 'win32' ? 'windows' : 'macos'

afterEach(async () => {
  await clearScanIndexes()
  if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true })
  fixtureDirectory = null
})

function scan(root: string, scanId: string): Promise<{ events: ScanEventV1[]; summary: ScanSummaryV1 }> {
  return new Promise((resolve) => {
    const events: ScanEventV1[] = []
    scanDirectoryIndexedStreaming(
      root,
      { scanId, rootId: 'root-0', profile: 'interactive' },
      (event) => events.push(event),
      ({ summary }) => resolve({ events, summary }),
    )
  })
}

async function waitForIndex(root: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await getVerifiedScanIndex(root)) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for the scan index')
}

describe('indexed scanner', () => {
  it('replays an unchanged root and falls back after explicit invalidation', async () => {
    fixtureDirectory = await mkdtemp(path.join(tmpdir(), 'nerion-indexed-scan-'))
    const root = path.join(fixtureDirectory, 'root')
    const indexDirectory = path.join(fixtureDirectory, 'index')
    await mkdir(path.join(root, 'folder'), { recursive: true })
    await writeFile(path.join(root, 'folder', 'one.txt'), 'one')
    configureScanIndex(indexDirectory, { platform: hostPlatform, enableWatchers: false })

    const first = await scan(root, 'scan-1')
    expect(first.summary.source).toBe('filesystem')
    expect(first.summary.complete).toBe(true)
    expect(first.summary.latestChange).toBeGreaterThan(0)
    await waitForIndex(root)

    const second = await scan(root, 'scan-2')
    expect(second.summary.source).toBe('index')
    expect(second.summary.latestChange).toBe(first.summary.latestChange)
    expect(second.events.find(e => e.event === 'entry' && e.isDir)).toMatchObject({
      latestChange: expect.any(Number),
    })
    expect(second.events.filter((event) => event.event === 'entry')).toHaveLength(first.summary.entryCount)
    expect(second.events.every((event) => event.scanId === 'scan-2')).toBe(true)

    invalidateScanIndexesForPaths([path.join(root, 'folder', 'one.txt')])
    const third = await scan(root, 'scan-3')
    expect(third.summary.source).toBe('filesystem')
  })

  it('matches a fresh walk after a file grows and another is replaced, even with cross-root links', async () => {
    fixtureDirectory = await mkdtemp(path.join(tmpdir(), 'nerion-quick-scan-'))
    const roots = ['one', 'two'].map(name => path.join(fixtureDirectory!, name))
    configureScanIndex(path.join(fixtureDirectory, 'index'), { platform: hostPlatform, enableWatchers: false })
    for (const root of roots) await mkdir(path.join(root, 'inside'), { recursive: true })
    const first = path.join(roots[0], 'inside', 'first')
    const second = path.join(roots[1], 'inside', 'second')
    const old = path.join(roots[1], 'old')
    const changed = path.join(roots[1], 'changed')
    await writeFile(first, 'shared')
    await link(first, second)
    await writeFile(old, 'old')
    await writeFile(changed, 'v1')

    async function collect(workers: 1 | 2) {
      const seen = new Set<string>()
      const apply = roots.map(root => crossRootAccounting(root, hostPlatform, seen))
      const events: ScanEventV1[] = []
      const summaries: ScanSummaryV1[] = []
      await new Promise<void>(resolve => scanRootsInOrder(roots, 'quick', workers,
        (index, e) => events.push(e.event === 'entry' ? apply[index](e) : e),
        (_, summary) => summaries.push(summary), resolve))
      return { events, summaries }
    }

    const initial = await collect(2)
    expect(initial.events).toContainEqual(expect.objectContaining({ path: second, hardlinkDuplicate: true, allocatedBytes: 0 }))
    await writeFile(changed, 'updated'.repeat(8192))
    await rm(old)
    await writeFile(path.join(roots[1], 'new'), 'new')
    invalidateScanIndexesForPaths([old, changed])
    const updated = await collect(2)
    expect(updated.summaries.map(s => s.source)).toEqual(['index', 'filesystem'])
    expect(updated.events).not.toContainEqual(expect.objectContaining({ path: old }))
    expect(updated.events).toContainEqual(expect.objectContaining({ path: changed, allocatedBytes: expect.any(Number) }))
    await clearScanIndexes()
    const fresh = await collect(1)
    expect(updated.events).toEqual(fresh.events)
    expect(updated.summaries.map(s => s.latestChange)).toEqual(fresh.summaries.map(s => s.latestChange))
  })
})
