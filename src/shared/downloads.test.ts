import { describe, expect, it } from 'vitest'
import { createCleanupCollector } from './cleanup-candidates'
import { inDownloads } from './downloads'

const home = '/Users/sample'
const file = (path: string, isDir = false) => ({
  name: path.split('/').pop()!, path, isDir, sizeKB: 200, latestChange: 1000,
})

describe('Downloads are opt-in', () => {
  it('keeps Quick, Deep and streaming background results free of personal downloads', () => {
    const folder = home + '/Downloads'
    const photos = file(folder + '/Photos', true)
    const items = [file(folder + '/Report.pdf'), file(folder + '/install.pkg'), file(folder + '/.env'),
      file(folder + '/ios.p12'), file(folder + '/vault.db'), file(folder + '/build.ipa'), photos]
    const cache = file(home + '/Library/Caches/Example', true)
    for (const mode of ['quick', 'deep', 'background']) {
      const collector = createCleanupCollector('macos', home, mode === 'deep' ? null : [folder, home + '/Library/Caches'], '/')
      if (mode === 'background') items.forEach(collector.consider)
      else collector.considerFolder(folder, items)
      collector.consider(cache)
      collector.consider(file(photos.path + '/holiday.jpeg'))
      collector.consider(file(home + '/Documents/Downloads/other.pkg'))
      const result = collector.finish()
      expect([...result.allCleanable.values()]).toEqual([cache])
      expect(result.downloads).toEqual(items.slice(0, 2))
      expect(result.manual).toHaveLength(0)
    }
  })

  it('recognizes Windows aliases and never matches an unrelated folder', () => {
    const base = 'C:/Users/Pat'
    const collector = createCleanupCollector('windows', base, null, 'c:/')
    const candidate = file('c:/USERS/pat/DownLoads/project.docx')
    collector.consider(candidate)
    expect(collector.finish().allCleanable.size).toBe(0)
    expect(collector.finish().downloads).toEqual([candidate])
    expect(inDownloads('C:\\users\\pat\\downloads\\a\\b', base, 'windows')).toBe(true)
    expect(inDownloads(home + '/Downloads/Project/__pycache__', home, 'macos')).toBe(true)
    expect(inDownloads(home + '/Downloads-old/photo.jpg', home, 'macos')).toBe(false)
    expect(inDownloads(home + '/Desktop/Downloads/paper.pdf', home, 'macos')).toBe(false)
  })
})
