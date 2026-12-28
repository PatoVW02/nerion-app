import { describe, expect, it } from 'vitest'
import { storageGuide, requiresStorageReview } from './storage-guide'
import { createCleanupCollector } from './cleanup-candidates'
import { getDefaultQuickScanFolders, isDevDependency, resolveQuickFolderPath } from './policy'

const home = '/Users/test'
const entry = (p: string, isDir = true, sizeKB = 100) => ({
  path: home + '/' + p, name: p.split('/').pop()!, isDir, sizeKB,
})

describe('developer disk usage', () => {
  it.each([
    ['.gradle/caches/9.4.1/transforms', 'build'],
    ['.gradle/caches/8.11.1/generated-gradle-jars', 'build'],
    ['.gradle/caches/build-cache-1', 'build'],
    ['.gradle/caches/modules-2', 'download'],
    ['.gradle/wrapper/dists/gradle-9.8.1-bin', 'download'],
    ['.m2/repository/org/robolectric/android-all-instrumented', 'download'],
    ['.npm/_cacache', 'download'],
    ['.npm/_npx', 'download'],
    ['.cargo/registry/src', 'review'],
    ['Library/pnpm/store/v11', 'keep'],
    ['Library/Caches/pnpm/v11/metadata-full', 'download'],
    ['Library/Caches/Homebrew/downloads', 'download'],
    ['Library/Caches/pip/wheels', 'download'],
    ['Library/Caches/CocoaPods/Pods', 'download'],
    ['Library/Caches/org.swift.swiftpm/repositories', 'download'],
    ['Library/Caches/ReactNative', 'download'],
    ['Library/Caches/Google/Chrome/Profile 2/Code Cache', 'app'],
    ['Library/Caches/Codex/Default/Partitions/codex-browser-app/Cache', 'app'],
    ['Library/Application Support/Code/CachedExtensionVSIXs', 'app'],
    ['Library/Developer/Xcode/DerivedData/Project-A/Index.noindex', 'build'],
    ['Library/Developer/Xcode/DerivedData/Project-A/SourcePackages/checkouts/Lib', 'keep'],
    ['Development/demo/android/app/.cxx', 'build'],
    ['Development/demo/node_modules/@example/pkg/android/build/intermediates', 'build'],
    ['Development/demo/ios/Packages/P/.build/arm64-apple-macosx', 'build'],
    ['Development/demo/ios/build/Debug-iphoneos', 'build'],
    ['Development/demo/node_modules', 'dependency'],
    ['Development/demo/ios/Pods', 'dependency'],
    ['Development/demo/.venv', 'dependency'],
    ['.android/avd/pixel.avd/snapshots', 'keep'],
    ['Library/Developer/CoreSimulator/Devices/abc', 'keep'],
    ['Library/Developer/Xcode/Archives/2026-01-01/app.xcarchive', 'keep'],
    ['Development/Release.dSYM', 'keep'],
    ['Development/app.xcodeproj', 'keep'],
    ['.gradle', 'keep'],
    ['Development/Client/build', 'review'],
    ['Development/Client/dist', 'review'],
  ])('recognizes %s', (p, kind) => {
    expect(storageGuide(entry(p).path, true, home, 'macos')?.kind).toBe(kind)
  })

  it('keeps archives, signing keys and databases out of automatic cleanup', () => {
    for (const file of ['app.ipa', 'app.aab', '.env.prod', 'auth.p12', 'local.db', 'saved.sqlite-wal', 'build.mobileprovision', 'symbols.zip']) {
      expect(requiresStorageReview(entry('Downloads/' + file).path, false, home, 'macos')).toBe(true)
    }
    for (const folder of ['.gradle', '.m2', 'target', 'vendor', 'env', '.build']) expect(isDevDependency(entry(folder))).toBe(false)
    expect(storageGuide('/private/tmp/XcodeDistPipeline.test/Root', true, home, 'macos')?.kind).toBe('keep')
  })

  it('does not turn lookalikes or protected locations into cleanup suggestions', () => {
    for (const p of ['Documents/.npm/_cacache', 'Downloads/Cache', '.gradle/caches/9.1/transforms-old', 'Development/build/intermediates'])
      expect(storageGuide(entry(p).path, true, home, 'macos')).toBeNull()
    for (const p of ['.git/android/.cxx', 'Library/CloudStorage/Client/android/.cxx', 'app.xcarchive/android/.cxx'])
      expect(storageGuide(entry(p).path, true, home, 'macos')?.kind).toBe('keep')
  })

  it('keeps the new quick scans opt-in and recognizes Windows paths', () => {
    expect(getDefaultQuickScanFolders('macos')).not.toContain('Development projects')
    expect(resolveQuickFolderPath('Gradle caches', home, 'macos')).toBe(home + '/.gradle/caches')
    expect(resolveQuickFolderPath('Development projects', home, 'macos')).toBe(home + '/Development')
    const win = 'C:\\Users\\Test'
    expect(resolveQuickFolderPath('Android test images', win, 'windows')).toBe(win + '\\.m2\\repository\\org\\robolectric')
    expect(storageGuide(win + '\\.GRADLE\\caches\\8.2\\transforms', true, win, 'windows')?.kind).toBe('build')
    expect(storageGuide(win + '\\AppData\\Roaming\\Code\\Cache', true, win, 'windows')?.kind).toBe('app')
    expect(storageGuide('C:\\Windows\\android\\.cxx', true, win, 'windows')?.kind).toBe('keep')
  })

  it('prefers the narrower cache to a dependency or downloads parent in either scan order', () => {
    const project = 'Downloads/Demo'
    const dependency = project + '/node_modules'
    const cache = dependency + '/example/android/.cxx'
    const rows = [entry(project), entry(dependency), entry(cache), entry(cache), entry('Downloads/ordinary.txt', false)]
    for (const entries of [rows, [...rows].reverse()]) {
      const scan = createCleanupCollector('macos', home, [home + '/Downloads'], null)
      entries.forEach(scan.consider)
      const result = scan.finish()
      expect(result.manual.map(s => s.entry.path)).toEqual([entry(cache).path])
      expect(result.overlapsReview(entry(project).path)).toBe(true)
      expect(result.allCleanable.size).toBe(0)
      expect(result.downloads).toEqual([entry('Downloads/ordinary.txt', false)])
    }
  })

  it('keeps a Downloads folder from silently selecting an installed dependency', () => {
    const scan = createCleanupCollector('macos', home, [home + '/Downloads'], null)
    const project = entry('Downloads/Project')
    const deps = entry('Downloads/Project/node_modules')
    scan.consider(project)
    scan.consider(deps)
    const result = scan.finish()
    expect(result.overlapsReview(project.path)).toBe(true)
    expect([...result.allCleanable.values()]).toEqual([deps])
  })

  it('suppresses broad selections around protected items and limits suggestions to requested roots', () => {
    const scan = createCleanupCollector('macos', home, [home + '/Downloads'], null)
    const folder = 'Downloads/Demo/android/app/.cxx'
    ;[entry('Downloads/Demo'), entry(folder), entry(folder + '/signing.key', false), entry('.npm/_cacache')].forEach(scan.consider)
    const result = scan.finish()
    expect(result.manual).toHaveLength(1)
    expect(result.manual[0]).toMatchObject({ caution: 'credentials', guide: { kind: 'keep' } })
    expect(result.cautionFor(entry('Downloads/Demo').path)).toBe('credentials')
    expect(result.allCleanable.size).toBe(0)
  })

  it('distinguishes Xcode build indexes from test and distribution symbols', () => {
    const scan = createCleanupCollector('macos', home, null, home)
    const root = 'Development/Demo/ios/Packages/Net/.build/'
    scan.consider(entry(root + 'out'))
    scan.consider(entry(root + 'out/Intermediates.noindex/XCBuildData/build.db', false))
    scan.consider(entry(root + 'arm64-apple-macosx'))
    scan.consider(entry(root + 'arm64-apple-macosx/debug/NetPackageTests.dSYM'))
    const result = scan.finish()
    expect(result.manual.map(item => item.guide.kind)).toEqual(['build', 'keep'])
    expect(result.manual[1].caution).toBe('symbols')
    expect(result.allCleanable.size).toBe(0)
  })

  it('prevents overlap with a selected tool cache or already counted hard links', () => {
    const scan = createCleanupCollector('macos', home, [home + '/Library/Caches'], null)
    const paths = ['Library/Caches/Google', 'Library/Caches/Google/Chrome/Default/Cache', 'Library/Caches/org.swift.swiftpm/repositories']
    paths.forEach(p => scan.consider(entry(p)))
    scan.consider(entry('Library/Caches/pip/wheels', true, 0))
    expect(scan.finish().manual.map(s => s.entry.path)).toEqual(paths.slice(1).map(p => entry(p).path))
    expect(scan.finish().allCleanable.size).toBe(0)
  })
})
