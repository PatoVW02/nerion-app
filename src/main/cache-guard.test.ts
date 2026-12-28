import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { cacheGuard } from './cache-guard'

let home: string
let root: string
beforeEach(async () => {
  home = await mkdtemp(await realpath(tmpdir()) + '/nerion-guard-')
  root = home + '/Library/Caches'
})
afterEach(() => rm(home, { recursive: true, force: true }))

describe('rechecking a Mac cache before removal', () => {
  it('rechecks app activity, including when an app restarts after preview', async () => {
    const path = root + '/Google/Chrome/Default/Cache'
    await mkdir(path + '/Cache_Data', { recursive: true })
    let active: boolean | null = false
    const check = cacheGuard(home, async () => active)
    await expect(check(path)).resolves.toBeUndefined()
    active = true
    await expect(check(path)).rejects.toThrow('Quit Google Chrome')
    active = null
    await expect(check(path)).rejects.toThrow('verify')
    active = false
    await mkdir(path + '/Unknown content')
    await expect(check(path)).rejects.toThrow('web cache')
  })
  it('checks metadata without traversing links or accepting missing package descriptions', async () => {
    const key = 'b'.repeat(32) + '-123ab'
    const pods = root + '/CocoaPods/Pods'
    const path = pods + '/External/hermes-engine/' + key
    const folder = path + '/destroot/hermesvm.framework'
    const spec = pods + '/Specs/External/hermes-engine'
    await mkdir(folder + '/Versions/1', { recursive: true })
    await mkdir(spec, { recursive: true })
    const check = cacheGuard(home)
    await expect(check(path)).rejects.toThrow('CocoaPods')
    await writeFile(spec + '/' + key + '.podspec.json', '{}')
    await symlink('1', folder + '/Versions/Current')
    await expect(check(path)).resolves.toBeUndefined()
    await symlink(home, folder + '/Resources')
    await expect(check(path)).rejects.toThrow('CocoaPods')
  })
  it('refuses new protected content between preview and removal', async () => {
    const key = '1'.repeat(32) + '-aaaaa'
    const pods = root + '/CocoaPods/Pods'
    const path = pods + '/External/React-Core-prebuilt/' + key
    const spec = pods + '/Specs/External/React-Core-prebuilt'
    await mkdir(path + '/Headers', { recursive: true })
    await mkdir(path + '/React.xcframework', { recursive: true })
    await mkdir(spec, { recursive: true })
    await writeFile(spec + '/' + key + '.podspec.json', '{}')
    await expect(cacheGuard(home, undefined, true)(path)).resolves.toBeUndefined()
    await mkdir(path + '/Headers/Symbols.dSYM')
    await expect(cacheGuard(home)(path)).rejects.toThrow('CocoaPods')
  })
})
