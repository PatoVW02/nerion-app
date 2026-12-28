import { mkdtemp, realpath, mkdir, writeFile, rm, link, symlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOriginChecks, openState } from './cache-origins'

let home: string
beforeEach(async () => { home = await mkdtemp(join(await realpath(tmpdir()), 'nerion-origin-')) })
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

async function fixture() {
  const activity = vi.fn(async (): Promise<'idle' | 'open' | 'unknown'> => 'idle')
  const checks = createOriginChecks(home, activity)
  const py = join(home, 'Library/Application Support/pyinstaller/bincache00py31264bit')
  const root = join(py, 'arm64/adhoc/no-entitlements')
  const dir = join(root, '_polars_runtime_32')
  await mkdir(dir, { recursive: true })
  const binary = join(dir, 'native.abi3.so')
  const index = join(root, 'index.dat')
  await writeFile(binary, 'fixture')
  await writeFile(index, "{'_polars_runtime_32/native.abi3.so': bytearray(b'123')}")
  const gradle = join(home, '.gradle/wrapper/dists/gradle-8.14.3-all')
  const bucket = join(gradle, '0123456789abcdef')
  await mkdir(bucket, { recursive: true })
  const part = join(bucket, 'gradle-8.14.3-all.zip.part')
  const lock = join(bucket, 'gradle-8.14.3-all.zip.lck')
  await writeFile(part, Buffer.from('504b030450', 'hex'))
  await writeFile(lock, '')
  checks.observe({ name: basename(py), path: py, isDir: true })
  checks.observe({ name: basename(part), path: part, isDir: false })
  return { checks, activity, py, root, index, binary, gradle, bucket, part, lock }
}

describe('recognized generated cache contents', () => {
  it('checks names and ZIP signature and does not expose raw metadata or fingerprints', async () => {
    const { checks, activity } = await fixture()
    const result = await checks.inspect()
    expect(result).toMatchObject([
      { kind: 'pyinstaller', python: '3.12', arch: 'arm64', binaries: 1, libraries: ['Polars'], activity: 'idle' },
      { kind: 'gradle-part', version: '8.14.3', activity: 'idle' },
    ])
    expect(activity).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(result)).not.toMatch(/bytearray|stamp|native\.abi3|0123456789abcdef/)
  })
  it('keeps directories with personal files, mixed distributions or unknown markers out of generated results', async () => {
    const { checks, root, bucket, activity } = await fixture()
    await writeFile(join(root, 'work.txt'), 'do not touch')
    await writeFile(join(bucket, 'gradle-8.14.3-all.zip.ok'), '')
    expect(await checks.inspect()).toEqual([])
    expect(activity).not.toHaveBeenCalled()
  })
  it('excludes binaries missing from the cache index and ZIP fragments without the right header', async () => {
    const { checks, index, part } = await fixture()
    await writeFile(index, "{'different.so': bytearray(b'x')}")
    await writeFile(part, 'not a ZIP file')
    expect(await checks.inspect()).toEqual([])
  })
  it('ignores linked files and unexpected lock contents', async () => {
    const { checks, binary, lock, index } = await fixture()
    await link(binary, join(home, 'outside'))
    await writeFile(lock, 'user data')
    expect(await checks.inspect()).toEqual([])
    if (process.platform !== 'win32') {
      await rm(join(home, 'outside'))
      await rm(index)
      await symlink(binary, index)
      expect(await checks.inspect()).toEqual([])
    }
  })
  it('rechecks use and metadata right before removal and never probes arbitrary requests', async () => {
    const { checks, activity, py, part, gradle } = await fixture()
    await checks.inspect()
    await checks.beforeRemove(join(home, 'Downloads'))
    expect(activity).toHaveBeenCalledTimes(2)
    await expect(checks.beforeRemove(py)).resolves.toBeUndefined()
    activity.mockResolvedValueOnce('open')
    await expect(checks.beforeRemove(py)).rejects.toThrow('in use')
    activity.mockResolvedValueOnce('unknown')
    await expect(checks.beforeRemove(gradle)).rejects.toThrow('in use')
    await writeFile(part, Buffer.from('504b03045566', 'hex'))
    await expect(checks.beforeRemove(gradle)).rejects.toThrow('changed')
  })
  it('requires an observed control file for a negative handle check', () => {
    expect(openState('', '/control', ['/part'])).toBe('unknown')
    expect(openState('p1\nn/control\nn/unrelated\n', '/control', ['/part'])).toBe('unknown')
    expect(openState('p2\nn/control\n', '/control', ['/part'])).toBe('idle')
    expect(openState('p2\nn/control\np3\nn/part\n', '/control', ['/part'])).toBe('open')
  })
})
