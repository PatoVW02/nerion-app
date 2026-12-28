import { describe, expect, it } from 'vitest'
import { isContentOnlyProtectedRoot, isCriticalPath } from './policy'
import { pathProtection, scanProtection } from './protection'

const home = '/Users/Example'
describe('path protection', () => {
  it('protects the whole paired-device boundary while keeping unrelated build folders separate', () => {
    const base = home + '/Library/Developer'
    const protect = scanProtection('macos', home, [])
    for (const suffix of ['', '/CoreDevice', '/CoreDevice/DeviceFS', '/CoreDevice/DeviceFS/device/Apps'])
      expect(protect(base + suffix)).not.toBeNull()
    expect(protect(base + '/Xcode/DerivedData/Project/Build')).toBeNull()
  })

  it('keeps OS trees, built-in apps, privacy databases and other accounts locked', () => {
    for (const path of ['/', '/dev', '/DEV/Fd/0', '/etc/hosts', '/private/var/folders', '/tmp/name',
      '/SyStem//Library/Preferences', '/Users/Example/../../System/Library', '/Users/Another/Downloads',
      '/Applications/Safari.app', '/Applications/Utilities/Terminal.app/Contents', '/Applications/Other.app/Contents',
      '/Library/LaunchAgents/com.apple.example.plist', '/Library/Application Support/com.apple.TCC',
      '/Volumes/Disk', '/Volumes/Disk/system/Library', '/Volumes/Backup/Applications/Mail.app',
      home + '/Library/Keychains/login', home + '/Library/Messages/chat.db', home + '/Library/Mobile Documents/notes',
      home + '/Library/Application Support/com.apple.TCC/TCC.db', 'relative', '/example\0']) {
      expect(isCriticalPath(path, 'macos', home), path).toBe(true)
      expect(isContentOnlyProtectedRoot(path, 'macos', home), path).toBe(false)
    }
    expect(pathProtection(home + '/Library/Developer/CoreDevice/DeviceFS/paired/data', 'macos', home)?.title).toBe('Paired device data')
    expect(pathProtection(home + '/Library/Developer/Xcode/DerivedData/Project', 'macos', home)).toBeNull()
    expect(pathProtection(home + '/Downloads', 'macos', home)?.kind).toBe('root')
    expect(pathProtection('/Applications/Safari.app', 'macos', home)?.kind).toBe('app')
    for (const path of [home + '/Downloads/file', home + '/Development/demo/node_modules', home + '/Library/Caches/com.example',
      '/Applications/Example.app', '/Volumes/Data/Projects', '/systematic/docs']) {
      expect(pathProtection(path, 'macos', home), path).toBeNull()
    }
  })

  it('locks only the affected branches, including their containers', () => {
    const guard = scanProtection('macos', home, [
      { path: home + '/Dev/one/unreadable', code: 'permission-denied', message: 'EPERM' },
    ], [home + '/Dev/two/immutable'])
    expect(guard(home + '/Dev/One')?.kind).toBe('partial')
    expect(guard(home + '/Dev/one/unreadable/file')?.kind).toBe('partial')
    expect(guard(home + '/Dev/one/other')).toBeNull()
    expect(guard(home + '/Dev/two')?.kind).toBe('locked')
    expect(guard(home + '/Dev/two/immutable/file')?.kind).toBe('locked')
    expect(guard(home + '/Dev/two/immutable-other')).toBeNull()
    expect(guard(home + '/Dev')).toBeTruthy()
    expect(scanProtection('macos', home, [], [], true)(home + '/Dev')?.kind).toBe('partial')
  })

  it('protects Windows roots and partial subtrees across slash styles', () => {
    const guard = scanProtection('windows', 'C:\\Users\\Test', [
      { path: 'C:\\Users\\Test\\Data\\Blocked', code: 'permission-denied', message: 'EACCES' },
    ])
    expect(guard('c:/users/test/data')?.kind).toBe('partial')
    expect(guard('c:/users/test/data/files')).toBeNull()
    expect(guard('D:/Windows/System32')).toBeTruthy()
  })
})
