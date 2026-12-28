import { describe, expect, it } from 'vitest'
import { createCleanupCollector } from './cleanup-candidates'
import type { AppPlatform } from './platform'
import type { DiskEntry } from '../renderer/types'

const home = '/Users/test'
function entry(path: string, isDir = false, sizeKB = 10): DiskEntry {
  return { name: path.split(/[\\/]/).pop()!, path, isDir, sizeKB }
}
function results(rows: DiskEntry[], paths: string[] | null, root: string, platform: AppPlatform = 'macos', user = home) {
  const c = createCleanupCollector(platform, user, paths, root)
  rows.forEach(c.consider)
  const result = c.finish()
  return {
    standard: [...result.allCleanable.keys()].sort(),
    downloads: result.downloads.map(e => e.path).sort(),
    manual: result.manual.map(s => [s.entry.path, s.guide.kind, s.caution]).sort(),
  }
}

describe('recommendations follow the location, independent of scan mode', () => {
  it('recognizes the same macOS items in a Quick, home or volume scan in either event order', () => {
    const roots = ['Library/Caches', 'Library/Logs', 'Downloads', '.Trash', 'Library/Developer'].map(x => home + '/' + x)
    const names = ['Library/Caches/ordinary', 'Library/Logs/app.log', 'Downloads/demo.zip', '.Trash/old.txt']
    const rows = names.map((p, i) => entry(home + '/' + p, i === 0))
    rows.push(entry(home + '/Library/Caches/ordinary/icon'),
      entry(home + '/Library/Caches/Homebrew/downloads', true),
      entry(home + '/Library/Caches/mixed', true),
      entry(home + '/Library/Caches/mixed/signing.key'),
      entry(home + '/Downloads/local.db'),
      entry(home + '/Library/Developer/Xcode/DerivedData/Demo/Build', true),
      entry(home + '/Downloads/project', true),
      entry(home + '/Downloads/project/node_modules', true))
    const expected = results(rows, roots, home + '/Library')
    expect(expected.downloads).toEqual([home + '/Downloads/demo.zip'])
    expect(expected.standard).toEqual([...names.filter(p => !p.startsWith('Downloads/')), 'Downloads/project/node_modules'].map(n => home + '/' + n).sort())
    expect(expected.manual).toHaveLength(2)
    for (const root of ['/', home]) {
      expect(results([...rows, ...roots.map(x => entry(x, true))].reverse(), null, root)).toEqual(expected)
    }
    expect(results(rows, null, home + '/Library/Logs').standard).toEqual([home + '/Library/Logs/app.log'])
  })

  it('does not treat arbitrary names, personal folders or unscanned content as cleanup locations', () => {
    const rows = ['Desktop/family.png', 'Documents/work', 'Library/LogsBackup/a', 'Development/Downloads/data',
      'Music/sample.mp3', 'Library/Caches/mixed/personal', 'Library/Logs/file.log', 'Downloads/one.pdf', '.Trash/test'].map(x => entry(home + '/' + x))
    expect(results(rows, [home + '/Development/Downloads'], home).standard).toEqual([])
    expect(results(rows, null, home + '/Development').standard).toEqual([])
    expect(results(rows, null, '/').downloads).toEqual([home + '/Downloads/one.pdf'])
    expect(results(rows, null, '/').standard).toEqual(['.Trash/test', 'Library/Logs/file.log'].map(s => home + '/' + s))
    expect(results(rows, [home + '/Library/Logs'], home).standard).toEqual([home + '/Library/Logs/file.log'])
  })

  it('matches streamed suggestions without reading ordinary file paths in the display tree', () => {
    const c = createCleanupCollector('macos', home, null, '/')
    c.considerFolder(home + '/Downloads', [entry(home + '/Downloads/readme.txt')])
    c.considerFolder(home + '/Library/Caches', [entry(home + '/Library/Caches/mixed', true)])
    c.considerFolder(home + '/Library/Caches/mixed', [entry(home + '/Library/Caches/mixed/internal.key')])
    c.considerFolder(home + '/Development', [{
      name: 'ordinary.txt', isDir: false, sizeKB: 4,
      get path(): string { throw new Error('unnecessary path expansion') },
    }])
    const results = c.finish()
    expect(results.allCleanable.size).toBe(0)
    expect(results.downloads).toEqual([entry(home + '/Downloads/readme.txt')])
  })

  it('uses the same content boundaries and preserves native Windows paths', () => {
    const h = 'C:\\Users\\Test'
    const roots = ['AppData\\Local\\Temp', 'AppData\\Local\\Logs', 'Downloads'].map(x => h + '\\' + x)
    const rows = roots.map(x => entry(x.toLowerCase() + '\\Test.txt'))
    const quick = results(rows, roots, h, 'windows', h)
    expect(quick.standard).toEqual(rows.slice(0, 2).map(e => e.path).sort())
    expect(quick.downloads).toEqual([rows[2].path])
    expect(results([...rows, ...roots.map(x => entry(x, true))], null, 'C:\\', 'windows', h)).toEqual(quick)
  })
})
