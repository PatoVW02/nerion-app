import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  promises as fs,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScanEventV1, ScanSummaryV1 } from '../shared/contracts'

vi.mock('./platform', () => ({
  getAppPlatform: () => process.platform === 'win32' ? 'windows' : 'macos',
  resolveScannerBinaryPath: () => null,
}))

import { scannerTesting } from './scanner'

it('recognizes only the two Mac virtual directories during traversal', () => {
  const virtual = scannerTesting.virtualDirectory
  expect(virtual('/dev/fd')).toBe(true)
  expect(virtual('/Users/me/Library/Developer/CoreDevice/DeviceFS')).toBe(true)
  expect(virtual('/System/Volumes/Data/Users/me/Library/Developer/CoreDevice/DeviceFS')).toBe(true)
  for (const path of ['/dev/fd-backup', '/Users/me/projects/dev/fd', '/Users/me/Projects/Library/Developer/CoreDevice/DeviceFS',
    '/Users/me/Library/Developer/CoreDevice/DeviceFS2', '/Users/me/Library/Developer/CoreSimulator/Devices'])
    expect(virtual(path)).toBe(false)
})

const fixtures: string[] = []

function fixture(): string {
  const value = mkdtempSync(join(tmpdir(), 'nerion-node-scanner-'))
  fixtures.push(value)
  return value
}

function scan(root: string): Promise<{ events: ScanEventV1[]; summary: ScanSummaryV1 }> {
  return new Promise((resolve) => {
    const events: ScanEventV1[] = []
    scannerTesting.spawnNodeFallback(
      root,
      { scanId: 'fallback-test', rootId: 'root-test' },
      (event) => events.push(event),
      ({ summary }) => resolve({ events, summary }),
    )
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const path of fixtures.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('Node scanner fallback', () => {
  it('recovers a busy directory and interrupted metadata without double-counting', async () => {
    const root = fixture()
    writeFileSync(join(root, 'file'), 'x')
    const readdir = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    vi.spyOn(fs, 'lstat').mockRejectedValueOnce(Object.assign(new Error('interrupted'), { code: 'EINTR' }))
    const result = await scan(root)
    expect(readdir).toHaveBeenCalledTimes(2)
    expect(result.summary).toMatchObject({ complete: true, entryCount: 1, issueCount: 0 })
    expect(result.events.filter(e => e.event === 'entry')).toHaveLength(1)
  })

  it.each([['EPERM', 1], ['EACCES', 1], ['EAGAIN', 2]])('reports persistent %s without repeated scanning', async (code, calls) => {
    const root = fixture()
    const readdir = vi.spyOn(fs, 'readdir').mockRejectedValue(Object.assign(new Error(code), { code }))
    const result = await scan(root)
    expect(readdir).toHaveBeenCalledTimes(calls)
    expect(result.summary).toMatchObject({ complete: false, issueCount: 1, latestChange: 0 })
    expect(result.events[0]).toMatchObject({ event: 'issue', issue: { path: root,
      code: code === 'EAGAIN' ? 'io-error' : 'permission-denied' } })
  })

  it('reports recent nested edits even when enclosing directories are old', async () => {
    const root = fixture()
    const dir = join(root, 'project')
    mkdirSync(dir)
    const file = join(dir, 'app.ts')
    writeFileSync(file, 'test')
    const recent = 1700000000
    utimesSync(file, recent, recent)
    for (const folder of [root, dir]) utimesSync(folder, recent - 86400, recent - 86400)
    const result = await scan(root)
    expect(result.summary.latestChange).toBe(recent)
    expect(result.events.find(e => e.event === 'entry' && e.isDir)).toMatchObject({ latestChange: recent })
  })

  it('preserves unusual Unicode names, allocated bytes, and hard-link identity without following symlinks', async () => {
    const root = fixture()
    const nested = join(root, 'unicode-ñ')
    mkdirSync(nested)
    const unusual = join(nested, 'unusual-ñame.txt')
    const hardlink = join(nested, 'hardlink.txt')
    const sparse = join(nested, 'sparse.bin')
    writeFileSync(unusual, 'fallback protocol fixture')
    linkSync(unusual, hardlink)
    writeFileSync(sparse, '')
    truncateSync(sparse, 16 * 1024 * 1024)
    if (process.platform !== 'win32') symlinkSync(unusual, join(nested, 'ignored-symlink'))

    const result = await scan(root)
    const entries = result.events.filter((event) => event.event === 'entry')
    const linkedEntries = entries.filter((entry) => entry.path === unusual || entry.path === hardlink)

    expect(result.summary).toMatchObject({ complete: true, cancelled: false, issueCount: 0 })
    expect(entries.some((entry) => entry.path === unusual)).toBe(true)
    expect(linkedEntries).toHaveLength(2)
    expect(linkedEntries.filter((entry) => entry.hardlinkDuplicate)).toHaveLength(1)
    expect(linkedEntries.find((entry) => !entry.hardlinkDuplicate)?.allocatedBytes).toBeGreaterThan(0)
    expect(linkedEntries.find((entry) => entry.hardlinkDuplicate)?.allocatedBytes).toBe(0)
    expect(new Set(linkedEntries.map((entry) => `${entry.device}:${entry.inode}`)).size).toBe(1)
    expect(entries.some((entry) => entry.path.endsWith('ignored-symlink'))).toBe(false)
    expect(entries.find(entry => entry.path === sparse)).toMatchObject({ device: null, inode: null })
    const sparseStats = lstatSync(sparse)
    const expectedSparseBytes = process.platform === 'win32'
      ? Number(sparseStats.size)
      : typeof sparseStats.blocks === 'number' ? sparseStats.blocks * 512 : Number(sparseStats.size)
    expect(entries.find((entry) => entry.path === sparse)?.allocatedBytes).toBe(expectedSparseBytes)
  })

  it.skipIf(process.platform === 'win32')('preserves tabs and newlines in names on filesystems that support them', async () => {
    const root = fixture()
    const unusual = join(root, 'tab\tline\nname.txt')
    writeFileSync(unusual, 'fallback protocol fixture')

    const result = await scan(root)
    const entries = result.events.filter((event) => event.event === 'entry')

    expect(result.summary).toMatchObject({ complete: true, cancelled: false, issueCount: 0 })
    expect(entries).toContainEqual(expect.objectContaining({
      name: 'tab\tline\nname.txt',
      path: unusual,
    }))
  })

  it('rejects byte names that cannot round-trip through UTF-8', () => {
    expect(scannerTesting.decodeExactUtf8Name(Buffer.from('valid-unicode-ñ'))).toBe('valid-unicode-ñ')
    expect(scannerTesting.decodeExactUtf8Name(Buffer.from([0x69, 0x6e, 0x76, 0xff]))).toBeNull()
  })
})

describe('native scanner scheduling', () => {
  it('preserves the journal cursor and rejects a missing entry', async () => {
    const script = join(fixture(), 'mock-scanner.cjs')
    const run = (entryCount: number) => new Promise<ScanSummaryV1>(resolve => {
      const message = JSON.stringify({
        protocolVersion: 1, event: 'summary', scanId: 'scan', rootId: 'r',
        entryCount, issueCount: 0, complete: true, journalId: '9876543210',
      })
      writeFileSync(script, 'process.stdout.write(' + JSON.stringify(message) + ')')
      scannerTesting.spawnNativeScanner(process.execPath, script, { scanId: 'scan', rootId: 'r' },
        () => {}, ({ summary }) => resolve(summary))
    })
    expect(await run(0)).toMatchObject({ journalId: '9876543210', complete: true })
    expect(await run(1)).toMatchObject({ complete: false, fatalError: 'Some scanner entries were missing.' })
  })

  it('uses macOS disk throttling and a background QoS clamp for scheduled scans', () => {
    expect(scannerTesting.nativeScannerLaunch('/scanner', ['/root'], 'background', 'darwin')).toEqual({
      command: '/usr/sbin/taskpolicy',
      args: ['-d', 'throttle', '-c', 'background', '-b', '/scanner', '/root'],
    })
  })

  it('uses utility QoS interactively and launches the scanner directly on Windows', () => {
    expect(scannerTesting.nativeScannerLaunch('/scanner', ['/root'], 'interactive', 'darwin')).toEqual({
      command: '/usr/sbin/taskpolicy',
      args: ['-d', 'throttle', '-c', 'utility', '/scanner', '/root'],
    })
    expect(scannerTesting.nativeScannerLaunch('scanner.exe', ['C:\\Root'], 'interactive', 'win32')).toEqual({
      command: 'scanner.exe',
      args: ['C:\\Root'],
    })
  })
})

describe('compact Mac native packets', () => {
  const options = { scanId: 'scan', rootId: 'r' }
  const parse = (rows: unknown, overrides = {}) => scannerTesting.parseNativeEvent(JSON.stringify({
    protocolVersion: 1, event: 'entries', ...options, rows, ...overrides,
  }), options)

  it('keeps exact names, folder activity, link identity, flags and byte rounding', () => {
    const events = parse([
      ['/Users/a/', 'a\\b\n"ñ', 1025, 0],
      [null, 'folder', 8192, 5, 40],
      ['/else/', 'link', 0, 6, '3', '18446744073709551615'],
    ])
    expect(events).toMatchObject([
      { ...options, path: '/Users/a/a\\b\n"ñ', isDir: false, allocatedBytes: 1025, sizeKB: 2 },
      { ...options, path: '/Users/a/folder', isDir: true, locked: true, latestChange: 40 },
      { ...options, path: '/else/link', hardlinkDuplicate: true, locked: true, device: '3', inode: '18446744073709551615' },
    ])
  })

  it('rejects an entire malformed, oversized or mismatched packet', () => {
    const valid = ['/', 'a', 2, 0]
    expect(parse([valid], { scanId: 'old' })).toBeNull()
    expect(parse([valid], { rootId: 'other' })).toBeNull()
    expect(parse([valid], { protocolVersion: 9 })).toBeNull()
    expect(parse([valid])).toHaveLength(1)
    expect(parse([[null, 'x', 1, 0]])).toBeNull()
    expect(parse(Array(257).fill(valid))).toBeNull()
    for (const bad of [
      [null, '../outside', 1, 0], ['/a/../', 'x', 1, 0], [null, 'x', 0, 1],
      [null, 'x', 0, 2], [null, 'x', 0, 3, 3], [null, 'x', 0, 8], [null, 'x', -1, 0],
      [null, 'x', 0, 0, '1', 200], [null, 'x', 1, 1, -2],
    ]) expect(parse([valid, bad])).toBeNull()
  })
})
