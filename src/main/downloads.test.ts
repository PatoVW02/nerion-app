import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { downloadGuard, inspectDownloads } from './downloads'

let home: string, folder: string
const day = 86_400_000
const later = () => Date.now() + 40 * day
function add(name: string, content: Buffer | string = name) {
  const path = join(folder, name)
  writeFileSync(path, content)
  return path
}

describe('local Downloads review', () => {
  beforeEach(() => {
    home = mkdtempSync(join(process.cwd(), '.nerion-downloads-'))
    folder = join(home, 'Downloads')
    mkdirSync(folder)
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('age alone never makes individual personal files, archives or fake installers candidates', async () => {
    const paths = ['ID.pdf', 'tax.zip', 'Book.epub', 'video.mov', 'work.psd', 'old.docx',
      'random.exe', 'Setup.pkg', 'setup.dmg', 'app.msi', 'keys.pem.part'].map(name => add(name))
    expect((await inspectDownloads(paths, home, later())).findings).toHaveLength(0)
  })

  it('requires old creation and modification times plus installer evidence or an interrupted file extension', async () => {
    const installer = add('Client.pkg', 'xar!package')
    const part = add('Playground.zip.crdownload')
    const setup = add('Setup.exe', 'MZtest')
    const fresh = add('Other.pkg', 'xar!recent')
    utimesSync(installer, 10, 10)
    expect((await inspectDownloads([installer, part, setup], home)).findings).toHaveLength(0)
    const date = new Date(later() - 10 * day)
    utimesSync(fresh, date, date)
    const report = await inspectDownloads([installer, part, setup, fresh], home, later())
    expect(report.findings.map(f => [f.path, f.kind])).toEqual([[installer, 'installer'], [part, 'partial'], [setup, 'installer']])
  })

  it('distinguishes installer disk images from arbitrary disk images', async () => {
    const image = Buffer.alloc(1024)
    image.write('koly', 512)
    const app = add('LocalApp-2.1-arm64.dmg', image)
    const personal = add('Documents.dmg', Buffer.concat([Buffer.from('data'), image]))
    mkdirSync(join(home, 'Applications', 'LocalApp.app'), { recursive: true })
    const report = await inspectDownloads([personal, app], home, later())
    expect(report.findings).toMatchObject([{ kind: 'image', path: app }])
  })

  it('compares all bytes, keeps one copy, and never calls a similarly named edited file a duplicate', async () => {
    const original = Buffer.alloc(300_000, 3)
    const a = add('document.pdf', original)
    const b = add('document (1).pdf', original)
    const c = add('another name.txt', original)
    original[290_123] = 5
    const d = add('document (2).pdf', original)
    const report = await inspectDownloads([b, d, a, a, c], home)
    expect(report.limited).toBe(false)
    expect(report.findings).toHaveLength(2)
    const kept = report.findings.map(f => f.kind === 'duplicate' && f.keeper)
    expect(kept[0]).toBe(kept[1])
    expect([a, c]).toContain(kept[0])
    expect(report.findings.every(f => f.path !== d && f.path !== kept[0])).toBe(true)
    expect(report.findings.some(f => f.path === b)).toBe(true)
  })

  it('keeps the original even when both copies look like older installers', async () => {
    const b = add('Client (1).pkg', 'xar!same')
    const a = add('Client.pkg', 'xar!same')
    const { findings } = await inspectDownloads([b, a], home, later())
    expect(findings).toMatchObject([{ path: b, keeper: a, kind: 'duplicate' }])
    await expect(downloadGuard(findings, [b], home)(b)).resolves.toBeUndefined()
    await expect(downloadGuard(findings, [a, b], home)(b)).rejects.toThrow(/changed/)
    renameSync(a, join(folder, 'renamed'))
    await expect(downloadGuard(findings, [b], home)(b)).rejects.toThrow(/changed/)
  })

  it('rejects a stale suggestion even when the replacement has the same size', async () => {
    const a = add('A.zip.part', '111')
    const { findings } = await inspectDownloads([a], home, later())
    const validate = downloadGuard(findings, [a], home)
    renameSync(a, join(folder, 'renamed'))
    add('A.zip.part', '222')
    await expect(validate(a)).rejects.toThrow(/changed/)
  })

  it('excludes folders, links, credentials and paths outside the actual Downloads folder', async () => {
    const link = add('unfinished.part')
    const other = join(folder, 'second.part')
    linkSync(link, other)
    const paths = [link, other, add('.secret.part'), add('ios.p12', 'xar!same'), add('file.pdf', 'xar!same'),
      add('../outside.part'), add('empty.part', ''), join(folder, 'folder.part')]
    mkdirSync(paths[7])
    if (process.platform !== 'win32') {
      const symlink = join(folder, 'link.part')
      symlinkSync(paths[5], symlink)
      paths.push(symlink)
    }
    expect((await inspectDownloads(paths, home, later())).findings).toHaveLength(0)
    expect((await inspectDownloads([join(folder, 'missing')], home)).limited).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('refuses a redirected Downloads root', async () => {
    const real = join(home, 'elsewhere')
    renameSync(folder, real)
    symlinkSync(real, folder)
    await expect(inspectDownloads([join(folder, 'a')], home)).rejects.toThrow(/Downloads/)
  })
})
