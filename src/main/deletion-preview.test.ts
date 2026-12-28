import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shell } from 'electron'
import { checkReviewedMode, previewCleanup } from './deletion-preview'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))

const windows = process.platform === 'win32'
const size = (file: string) => windows ? statSync(file).size : statSync(file).blocks * 512
let home: string

describe('read-only cleanup preview', () => {
  beforeEach(() => { home = mkdtempSync(join(process.cwd(), '.nerion-preview-')) })
  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
    expect(shell.trashItem).not.toHaveBeenCalled()
  })

  it('deduplicates, uses current allocation and skips missing and protected paths', async () => {
    const file = join(home, 'test')
    writeFileSync(file, 'test')
    const { items } = await previewCleanup([file, file, home, join(home, 'missing')], false, home)
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({ allocatedBytes: size(file), disposition: 'trash', directory: false })
    expect(items[1]).toMatchObject({ disposition: 'unavailable', problem: 'Protected location' })
    expect(items[2]).toMatchObject({ disposition: 'unavailable', problem: 'Already missing' })
    expect((await previewCleanup([file], true, home)).items[0].disposition).toBe('permanent')
    expect(existsSync(file)).toBe(true)
  })

  it('uses only contents for a protected folder and never includes its own allocation', async () => {
    const dir = join(home, 'Downloads')
    mkdirSync(dir)
    const path = join(dir, 'example')
    writeFileSync(path, Buffer.alloc(4096))
    expect((await previewCleanup([dir], false, home)).items[0]).toMatchObject({
      contentsOnly: true, allocatedBytes: size(path), directory: true, disposition: 'trash',
    })
  })

  it.skipIf(windows)('flags existing Trash as permanent even with immediate deletion disabled', async () => {
    const trash = join(home, '.Trash')
    mkdirSync(trash)
    const file = join(trash, 'old')
    writeFileSync(file, 'old')
    const { items } = await previewCleanup([trash, file], false, home)
    expect(items.every(x => x.alreadyInTrash && x.disposition === 'permanent')).toBe(true)
    expect(existsSync(file)).toBe(true)
  })

  it('counts hardlinked data once only if all its links are in a folder', async () => {
    const dir = join(home, 'links')
    mkdirSync(dir)
    const file = join(dir, 'first')
    writeFileSync(file, Buffer.alloc(4096))
    linkSync(file, join(dir, 'second'))
    const { items } = await previewCleanup([file, dir], true, home)
    expect(items[0]).toMatchObject({ allocatedBytes: 0, shared: [{ seen: 1, count: 2, bytes: size(file) }] })
    expect(items[1].allocatedBytes).toBe(size(dir) + size(file))
  })

  it.skipIf(windows)('never follows a symlink or counts its target', async () => {
    const link = join(home, 'link')
    symlinkSync(home, link)
    writeFileSync(join(home, 'fixture'), 'test')
    const { items } = await previewCleanup([link, join(link, 'fixture')], false, home)
    expect(items[0]).toMatchObject({ link: true, allocatedBytes: 0 })
    expect(items[1].disposition).toBe('unavailable')
  })

  it('does not return a misleading partial total at the traversal limit', async () => {
    const dir = join(home, 'large')
    mkdirSync(join(dir, ...Array(25).fill('child')), { recursive: true })
    const { items } = await previewCleanup([dir], true, home)
    expect(items[0].allocatedBytes).toBeUndefined()
    expect(items[0].disposition).toBe('permanent')
  })

  it('rejects invalid selections and mismatched cleanup settings', async () => {
    await expect(previewCleanup(['relative'], false)).rejects.toThrow(/selection/)
    expect(() => checkReviewedMode(false, true)).toThrow(/settings changed/)
    expect(() => checkReviewedMode(undefined, false)).toThrow(/settings changed/)
    expect(() => checkReviewedMode(true, true)).not.toThrow()
  })
})
