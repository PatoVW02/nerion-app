import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearScanIndexes, configureScanIndex, getVerifiedScanIndex,
  invalidateScanIndexesForPaths, scanIndexTesting,
} from './scan-index'

const journal = vi.hoisted(() => ({
  stop: vi.fn(), watch: vi.fn(), notify: undefined as ((path: string, flags: number) => void) | undefined,
  constants: { HistoryDone: 16, MustScanSubDirs: 1, UserDropped: 2, KernelDropped: 4, EventIdsWrapped: 8, RootChanged: 32 },
}))

vi.mock('node:module', async importOriginal => {
  const original = await importOriginal<typeof import('node:module')>()
  return { ...original, createRequire: () => () => journal }
})

async function fixture(extra = '') {
  const location = await mkdtemp(join(tmpdir(), 'nerion-verified-index-'))
  configureScanIndex(location, { platform: 'macos' })
  const root = join(location, 'root')
  const header = { type: 'header', version: 5, root, createdAt: 100, latestChange: 77, journalId: '1234' }
  const entry = {
    type: 'entry', path: join(root, 'one'), name: 'one', sizeKB: 4, allocatedBytes: 4096,
    isDir: false, locked: true, device: null, inode: null, hardlinkDuplicate: false,
  }
  const data = [header, entry, { type: 'footer', entryCount: 1 }].map(v => JSON.stringify(v)).join('\n')
  await writeFile(scanIndexTesting.indexFilePath(root)!, data + '\n' + extra)
  journal.watch.mockImplementation((_path, _since, cb) => {
    journal.notify = cb
    return journal.stop
  })
  return root
}

afterEach(async () => {
  await clearScanIndexes()
  journal.notify = undefined
  vi.clearAllMocks()
})

describe('validating a disk index while it loads', () => {
  it('waits for the journal, preserves locks and rejects later changes', async () => {
    const root = await fixture()
    const resolved = vi.fn()
    const result = getVerifiedScanIndex(root).then(value => { resolved(); return value })
    await vi.waitFor(() => expect(journal.notify).toBeDefined())
    expect(resolved).not.toHaveBeenCalled()
    journal.notify!(root, journal.constants.HistoryDone)
    expect(await result).toMatchObject({ latestChange: 77, entries: [{ name: 'one', locked: true }] })
    journal.notify!(join(root, 'one'), 0)
    expect(await getVerifiedScanIndex(root)).toBeNull()
    expect(journal.stop).toHaveBeenCalledOnce()
  })

  it('falls back to the disk if changes were lost during validation', async () => {
    const root = await fixture()
    const result = getVerifiedScanIndex(root)
    await vi.waitFor(() => expect(journal.notify).toBeDefined())
    journal.notify!(root, journal.constants.KernelDropped | journal.constants.HistoryDone)
    expect(await result).toBeNull()
    expect(journal.stop).toHaveBeenCalledOnce()
  })

  it('fails closed if a cleanup starts while an index is loading', async () => {
    const root = await fixture()
    const result = getVerifiedScanIndex(root)
    invalidateScanIndexesForPaths([join(root, 'one')])
    expect(await result).toBeNull()
  })

  it('stops a newly started watcher for an incomplete or malformed snapshot', async () => {
    const root = await fixture('{"type":"footer","entryCount":1}\n')
    expect(await getVerifiedScanIndex(root)).toBeNull()
    expect(journal.stop).toHaveBeenCalledOnce()
  })
})
