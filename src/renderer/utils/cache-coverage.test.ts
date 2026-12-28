import { describe, expect, it } from 'vitest'
import { createCleanupCollector } from '../../shared/cleanup-candidates'
import type { CacheReference } from '../../shared/cache-references'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import { cacheCoverage, separateReview } from './cache-coverage'
import { cacheSources, groupCaches } from './cache-groups'
import { sharedReview } from './shared-cache-review'
import { createProjectIndex } from './project-dependencies'
import { temporaryFiles } from './scan-overview'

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
    const params = { home, tree, summary: state, quick, groups, isPartial: index.isPartial,
      cautionFor: result.cautionFor, findings: [], unchecked: new Set<string>() }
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
  it('reconciles nested caches once and only offers separate, opt-in reviews', () => {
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
    const request = separateReview(report.lines.find(l => l.name.startsWith('CocoaPods'))!)!
    expect(request.startUnchecked).toBe(true)
    expect(request.entries.map(e => e.path)).toEqual([root + '/' + pod])
    for (const line of report.lines.filter(l => l.bucket !== 'check')) expect(separateReview(line)).toBeNull()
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
    expect(run(false, summary, [pin]).report.totals.keep).toBe(80)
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
    const quick = add('com.example.app', 30)
    add('Google', 50)
    add(chrome, 50)
    add(chrome + '/Cache_Data', 50)
    const { params } = run()
    const hidden = cacheCoverage({ ...params, quick: [], unchecked: new Set([quick.path]),
      findings: [{ path: root + '/' + chrome + '/file' }] })!
    expect(hidden.totals.keep).toBe(80)
    expect(hidden.lines.map(l => l.name)).toEqual(['Security review', 'Items you left out'])
    expect(run(false, { ...summary, complete: false }).report.totals.keep).toBe(80)
    expect(run(false, { ...summary, cancelled: true }).report).toBeNull()
    expect(cacheCoverage({ ...params, summary: null })).toBeNull()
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
