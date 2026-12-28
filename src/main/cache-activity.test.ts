import { describe, expect, it } from 'vitest'
import { isDerivedFolder, parseAppUse, parseRunning, readCacheActivity } from './cache-activity'

describe('local app activity evidence', () => {
  it('converts timestamps using the reported offset and requires the exact bundle identifier', () => {
    const output = 'kMDItemLastUsedDate       = 2026-01-05 10:00:00 -0600\nkMDItemCFBundleIdentifier = "org.example.App"\n'
    expect(parseAppUse(output, 'org.example.App')).toBe(Date.UTC(2026, 0, 5, 16) / 1000)
    expect(parseAppUse(output, 'org.example.Other')).toBeNull()
    expect(parseAppUse(output.replace('2026-01-05 10:00:00 -0600', '(null)'), 'org.example.App')).toBeNull()
    expect(parseAppUse('', 'org.example.App')).toBeNull()
  })
  it('does not treat an unreadable running-state response as closed', () => {
    expect(parseRunning('ASN:0x0-0x455-"Google_Chrome":\n')).toBe(true)
    expect(parseRunning('\n')).toBe(false)
    expect(parseRunning('Unknown service')).toBeNull()
  })
  it('only accepts direct Xcode output folder names and supported apps', async () => {
    const name = 'My App-' + 'a'.repeat(28)
    expect(isDerivedFolder(name)).toBe(true)
    for (const bad of [name + '/Info.plist', '../' + name, '/tmp/' + name, 'Demo', 1, '..', '\\' + name]) {
      expect(isDerivedFolder(bad)).toBe(false)
    }
    const empty = { apps: {}, workspaces: [] }
    expect(await readCacheActivity({ apps: ['/Applications/Mail.app', 'constructor'], derived: ['../' + name] })).toEqual(empty)
    expect(await readCacheActivity(null)).toEqual(empty)
  })
})
