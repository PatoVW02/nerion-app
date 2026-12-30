import { describe, expect, it } from 'vitest'
import { createCleanupCollector } from '../../shared/cleanup-candidates'
import type { CacheReference } from '../../shared/cache-references'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import { cacheChildren, cacheCoverage, cacheSelection, chooseCaches } from './cache-coverage'
import { cacheSources, groupCaches, reviewCaches } from './cache-groups'
import { sharedReview } from './shared-cache-review'
import { createProjectIndex } from './project-dependencies'
import { temporaryFiles } from './scan-overview'
import { changeSelection, initialSelection, securityExclusions, standardCleanup } from './clean-selection'

const home = '/Users/sample'
const root = home + '/Library/Caches'
const chrome = 'Google/Chrome/Default/Cache'
const key = 'a'.repeat(32) + '-abcde'
const pod = 'CocoaPods/Pods/External/React-Core-prebuilt/' + key
const spec = 'CocoaPods/Pods/Specs/External/React-Core-prebuilt/' + key + '.podspec.json'
const summary: ScanSummaryV1 = {
  protocolVersion: 1, event: 'summary', scanId: 'one', rootId: 'root', complete: true, cancelled: false,
  entryCount: 10, issueCount: 0, rootsCompleted: 1, rootsRequested: 1, fatalError: null,
  securityAnalysis: 'disabled', suspiciousCount: 0,
}
function fixture() {
  const tree = new Map<string, DiskEntry[]>()
  function add(relative: string, sizeKB = 10, isDir = true) {
    const path = root + '/' + relative
    const parent = path.slice(0, path.lastIndexOf('/'))
    const entry = { name: path.slice(parent.length + 1), path, isDir, sizeKB }
    tree.set(parent, [...tree.get(parent) ?? [], entry])
    if (isDir && !tree.has(path)) tree.set(path, [])
    return entry
  }
  function run(running: boolean | null = false, state = summary, references: CacheReference[] = []) {
    const collector = createCleanupCollector('macos', home, [root], root)
    for (const [parent, items] of tree) collector.considerFolder(parent, items)
    const result = collector.finish()
    const index = createProjectIndex(tree, home, state, [])
    const { sources } = cacheSources(result.manual, home)
    const groups = groupCaches(sources, index, {
      apps: { 'Google Chrome': { running, lastUsed: null } }, workspaces: [],
    }, undefined, sharedReview(index, home, { scanId: 'one', references, checked: references.length, incomplete: false }))
    const quick = temporaryFiles([...result.allCleanable.values()], 'macos', home, state, index.isPartial, [])
    const params = { home, tree, summary: state, quick, groups: reviewCaches(groups, 90), isPartial: index.isPartial,
      cautionFor: result.cautionFor, findings: [] }
    return { params, report: cacheCoverage(params)! }
  }
  function packages() {
    add('CocoaPods', 500)
    add('CocoaPods/Pods', 500)
    add(pod, 400)
    add(pod + '/Headers', 50)
    add(pod + '/React.xcframework', 350)
    add('CocoaPods/Pods/Release/Expo/Engine.dSYM', 95)
  }
  return { add, run, packages }
}
describe('measured Caches and suggested cleanup', () => {
  it('reconciles nested caches once and includes optional caches only after explicit selection', () => {
    const { add, run, packages } = fixture()
    add('com.example.cache', 20)
    add('Spark Desktop', 200)
    add('PassKit', 20)
    add('Google', 90)
    add(chrome, 60)
    add(chrome + '/Cache_Data', 60)
    packages()
    add(spec, 5, false)
    const { report, params } = run()
    expect(params.quick.map(e => e.name)).toEqual(['com.example.cache'])
    expect(report.total).toBe(830)
    expect(report.totals).toEqual({ quick: 20, check: 460, keep: 350 })
    expect(report.limitedProjects).toBe(true)
    expect(report.lines.find(l => l.name.includes('symbols'))?.sizeKB).toBe(100)
    expect(report.lines.reduce((sum, l) => sum + l.sizeKB, 0)).toBe(report.total)
    const choice = new Set(params.quick.map(e => e.path))
    const children = new Map()
    expect(cacheSelection(report, choice, children).sizeKB).toBe(20)
    const podFiles = report.lines.find(l => l.name.startsWith('CocoaPods'))!.entries
    const mixed = chooseCaches(choice, podFiles, true, children)
    const { request, sizeKB } = cacheSelection(report, mixed, children)
    expect(sizeKB).toBe(420)
    expect(request.entries.map(e => e.path)).toEqual([root + '/' + pod, root + '/com.example.cache'])
    expect(request.hints?.get(root + '/' + pod)?.caution).toBe(true)
    expect(chooseCaches(mixed, podFiles, false, children)).toEqual(choice)
    expect(report.lines.filter(l => l.locked).every(l => !l.entries.length)).toBe(true)
  })
  it('keeps unknown and running apps aside, and verifies the web cache layout after quitting', () => {
    const { add, run } = fixture()
    add('Google', 30)
    add(chrome)
    add(chrome + '/Cache_Data')
    expect(run(true).report.running).toBe(10)
    expect(run(true).report.totals.keep).toBe(30)
    expect(run(null).report.totals.check).toBe(0)
    expect(run(false).report.totals.check).toBe(10)
    add(chrome + '/Personal')
    expect(run().report.totals.keep).toBe(30)
  })
  it('requires the exact package description, expected top level and no protected descendants', () => {
    const { add, run, packages } = fixture()
    packages()
    add(spec + '.other', 1, false)
    expect(run().report.totals.keep).toBe(500)
    add(spec, 2, false)
    expect(run().report.totals.check).toBe(400)
    add(pod + '/Headers/user.sqlite', 5, false)
    expect(run().report.totals.keep).toBe(500)
  })
  it('recognizes Electron archives, never the whole folder or an arbitrary zip', () => {
    const { add, run } = fixture()
    add('electron', 80)
    add('electron/' + 'b'.repeat(64) + '/electron-v41.0.1-darwin-arm64.zip', 50, false)
    add('electron/other/electron-v41.0.1-darwin-arm64.zip', 30, false)
    expect(run().report.totals).toEqual({ quick: 0, check: 50, keep: 30 })
    const pin: CacheReference = { tool: 'electron', path: home + '/Projects/Demo/package.json', version: '41.0.1' }
    const pinned = run(false, summary, [pin]).report
    expect(pinned.totals.keep).toBe(80)
    const optional = pinned.lines.find(line => !line.locked)!
    expect(optional.entries).toHaveLength(1)
    const selected = chooseCaches(new Set(), optional.entries, true, new Map())
    const review = cacheSelection(pinned, selected, new Map())
    expect(review.sizeKB).toBe(50)
    expect(review.request.hints?.get(optional.entries[0].path)?.why).toContain('keeping')
    expect(review.request.hints?.get(optional.entries[0].path)?.caution).toBe(true)
    expect(chooseCaches(selected, optional.entries, false, new Map()).size).toBe(0)
  })
  it('respects an exact version in a project even when the project age is unknown', () => {
    const { add, run } = fixture()
    add('ReactNative', 50)
    add('ReactNative/reactnative-core-0.81.4-debug.tar.gz', 50, false)
    expect(run().report.totals.check).toBe(50)
    const ref: CacheReference = { tool: 'react', path: home + '/Development/Foo/package.json', version: '0.81.4' }
    expect(run(false, summary, [ref]).report.totals.keep).toBe(50)
  })
  it('honors exclusions, warning paths, incomplete scans and cancellation', () => {
    const { add, run } = fixture()
    const quick = add('com.example.cache', 30)
    add('Google', 50)
    add(chrome, 50)
    add(chrome + '/Cache_Data', 50)
    const { params } = run()
    const hidden = cacheCoverage({ ...params, findings: [{ path: root + '/' + chrome + '/file' }] })!
    expect(hidden.totals.keep).toBe(50)
    expect(hidden.lines.map(l => l.name)).toEqual(['Security review', 'App caches'])
    const off = cacheSelection(hidden, new Set(), new Map())
    expect(off.sizeKB).toBe(0)
    expect(hidden.lines.find(l => l.bucket === 'quick')!.entries).toEqual([quick])
    expect(run(false, { ...summary, complete: false }).report.totals.keep).toBe(80)
    expect(run(false, { ...summary, cancelled: true }).report).toBeNull()
    expect(cacheCoverage({ ...params, summary: null })).toBeNull()
  })
  it('keeps child-only choices precise and restores a whole cache without double counting', () => {
    const { add, run } = fixture()
    const parent = add('app', 90)
    const child = add('app/a', 40)
    const { report } = run()
    const children = cacheChildren([child])
    const selected = new Set([child.path, '/Library/Logs/log'])
    const some = cacheSelection(report, selected, children)
    expect(some.sizeKB).toBe(40)
    expect(some.partial.has(parent.path)).toBe(true)
    const all = chooseCaches(selected, [parent], true, children)
    expect(all.has(child.path)).toBe(false)
    expect(cacheSelection(report, all, children).sizeKB).toBe(90)
    expect(chooseCaches(all, [parent], false, children)).toEqual(new Set(['/Library/Logs/log']))
  })
  it('keeps a flagged updater out of both automatic selections, even when only a child is flagged', () => {
    const { add, run } = fixture()
    const updater = add('com.microsoft.VSCode.ShipIt', 939500)
    const other = add('com.microsoft.VSCode.ShipIt2', 422700)
    const logs = { ...other, path: home + '/Library/Logs/app.log', isDir: false, sizeKB: 500 }
    const findings = [{ path: updater.path + '/update/file' }]
    const flagged = securityExclusions(findings, home, 'macos')
    expect(flagged(updater.path)).toBe(true)
    expect(flagged(updater.path + '/update')).toBe(true)
    expect(flagged(other.path)).toBe(false)
    const { params } = run()
    const { temporary, systemEntries } = standardCleanup([updater, other, logs], 'macos', home,
      summary, params.isPartial, findings)
    expect(systemEntries).toEqual([other, logs])
    const defaults = initialSelection(systemEntries, [], home, 'macos')
    const report = cacheCoverage({ ...params, quick: temporary, findings })!
    expect(report.lines.find(l => l.name === 'Security review')).toMatchObject({ locked: true, entries: [] })
    expect(cacheSelection(report, defaults.scan, new Map()).request.entries).toEqual([other])
    const off = changeSelection(defaults, paths => chooseCaches(paths, temporary, false, new Map()))
    expect(off.scan).toEqual(new Set([logs.path]))
    const on = changeSelection(off, paths => chooseCaches(paths, temporary, true, new Map()))
    expect(on.automatic).toEqual(new Set([logs.path]))
    expect(on.scan).toEqual(defaults.scan)
  })
  it('drops stale choices when an app opens and never offers protected or unknown data', () => {
    const { add, run } = fixture()
    add('Google', 60)
    const cache = add(chrome, 55)
    add(chrome + '/Cache_Data', 55)
    const app = add('Editor.app', 40)
    const locked = add('locked', 50)
    const { params } = run()
    const guard = (path: string) => path === locked.path ? { kind: 'locked' as const, title: 'Locked', reason: '' } : null
    const selected = new Set([cache.path, app.path, locked.path, root + '/Google'])
    const closed = cacheCoverage({ ...params, protectionFor: guard })!
    expect(cacheSelection(closed, selected, new Map()).request.entries).toEqual([cache])
    const running = cacheCoverage({ ...run(true).params, protectionFor: guard })!
    expect(cacheSelection(running, selected, new Map()).sizeKB).toBe(0)
    expect(running.lines.every(line => !line.entries.length)).toBe(true)
  })
  it('cannot offer stale, overlapping or duplicate entries', () => {
    const { add, run } = fixture()
    const parent = add('Google', 30)
    add(chrome)
    add(chrome + '/Cache_Data')
    const { params } = run()
    expect(cacheCoverage({ ...params, groups: [...params.groups, ...params.groups] })!.totals.keep).toBe(30)
    parent.sizeKB = 5
    expect(run().report.totals.keep).toBe(5)
  })
})
