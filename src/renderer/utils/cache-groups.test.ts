import { describe, expect, it } from 'vitest'
import type { DiskEntry, ScanIssue, ScanSummaryV1 } from '../types'
import type { CacheActivity } from '../../shared/cache-activity'
import { createCleanupCollector } from '../../shared/cleanup-candidates'
import { cacheSources, groupCaches, reviewCaches, selectableCacheGroups, visibleCacheGroups } from './cache-groups'
import { createProjectIndex } from './project-dependencies'
import { pathParent } from './path'

const home = '/Users/sample'
const root = home + '/Development/Example'
const now = 1_900_000_000
const ago = (d: number) => now - d * 86400
const base: ScanSummaryV1 = {
  protocolVersion: 1, event: 'summary', scanId: 'one', rootId: 'root', complete: true, cancelled: false,
  entryCount: 10, issueCount: 0, rootsCompleted: 1, rootsRequested: 1, fatalError: null,
  securityAnalysis: 'disabled', suspiciousCount: 0,
}
const chrome = home + '/Library/Caches/Google/Chrome'
const code = home + '/Library/Application Support/Code'

function fixture() {
  const tree = new Map<string, DiskEntry[]>()
  function add(path: string, days = 120, sizeKB = 10, isDir = true) {
    const parent = pathParent(path)
    if (!tree.has(parent)) tree.set(parent, [])
    const entry = { path, name: path.split('/').pop()!, isDir, sizeKB, latestChange: isDir ? ago(days) : undefined }
    tree.get(parent)!.push(entry)
    if (isDir && !tree.has(path)) tree.set(path, [])
    if (path.startsWith(chrome + '/') && entry.name === 'Cache') add(path + '/Cache_Data', days, sizeKB)
    if (path.startsWith(chrome + '/') && entry.name === 'Code Cache') add(path + '/js', days, sizeKB)
    return entry
  }
  function project(p = root, days = 120) {
    add(p, days)
    add(p + '/.git')
    add(p + '/android')
    add(p + '/android/app')
    return add(p + '/android/app/.cxx', 120, 50)
  }
  function results(activity: CacheActivity | null = { apps: {}, workspaces: [] }, days = 90,
    summary: Partial<ScanSummaryV1> = {}, issues: ScanIssue[] = []) {
    const collector = createCleanupCollector('macos', home, null, '/')
    for (const [parent, rows] of tree) collector.considerFolder(parent, rows)
    const { manual } = collector.finish()
    const index = createProjectIndex(tree, home, { ...base, ...summary }, issues)
    const { sources, request } = cacheSources(manual, home)
    const groups = groupCaches(sources, index, activity)
    return { request, reviews: reviewCaches(groups, days, now * 1000) }
  }
  return { add, project, results }
}

describe('build and app cache review', () => {
  it('puts suggestions before larger shared tools, then sorts by visible size', () => {
    const { project, add, results } = fixture()
    const build = project()
    const small = add(home + '/.npm/_npx', 130, 3)
    const large = add(home + '/.npm/_cacache', 140, 900)
    const { reviews } = results()
    expect(reviews.map(g => g.sizeKB)).toEqual([50, 903])
    expect(reviews[1].items.map(i => i.entry.sizeKB)).toEqual([900, 3])
    expect(reviews[1].suggestedKB).toBe(0)
    const selected = new Set([small.path, build.path])
    expect(visibleCacheGroups(reviews, 'selected', '', selected).map(g => g.amount)).toEqual([50, 3])
    expect(visibleCacheGroups(reviews, 'all', '', selected).map(g => g.amount)).toEqual([50, 903])
    expect(visibleCacheGroups(reviews, 'older', '', selected)[0].items.map(i => i.entry.path)).toEqual([large.path, small.path])
  })
  it('groups nested Android caches with their checkout and distinguishes projects with identical names', () => {
    const { add, project, results } = fixture()
    project()
    project(home + '/Development/Other/Example', 2)
    add(root + '/node_modules/lib/android/.cxx', 110, 30)
    const { reviews } = results()
    expect(reviews).toHaveLength(2)
    expect(reviews[0]).toMatchObject({ root, status: 'idle', suggestedKB: 80, ageDays: 110 })
    expect(reviews[1]).toMatchObject({ status: 'recent', suggestedKB: 0 })
    expect(reviews[0].items.some(i => i.entry.path === root)).toBe(false)
  })
  it('combines Xcode and local caches only when the exact workspace is in the scan', () => {
    const { project, add, results } = fixture()
    project()
    add(root + '/ios')
    const ws = add(root + '/ios/Demo.xcworkspace')
    const folder = 'Demo-' + 'd'.repeat(28)
    add(home + '/Library/Developer/Xcode/DerivedData/' + folder + '/Build', 2)
    const unresolved = results()
    expect(unresolved.request.derived).toEqual([folder])
    expect(unresolved.reviews[1]).toMatchObject({ status: 'unknown', suggestedKB: 0 })
    const mapped = results({ apps: {}, workspaces: [{ folder, path: ws.path }] })
    expect(mapped.reviews).toHaveLength(1)
    expect(mapped.reviews[0]).toMatchObject({ root, sizeKB: 60, ageDays: 2, suggestedKB: 0 })
  })
  it('uses the newest profile write or app use and changes the threshold without rescanning', () => {
    const { add, results } = fixture()
    add(chrome + '/Default/Cache', 85)
    add(chrome + '/Profile 2/Code Cache', 65)
    const activity = { apps: { 'Google Chrome': { lastUsed: ago(80), running: false } }, workspaces: [] }
    const { reviews, request } = results(activity)
    expect(request.apps).toEqual(['Google Chrome'])
    expect(reviews).toHaveLength(1)
    expect(reviews[0]).toMatchObject({ ageDays: 65, status: 'recent', suggestedKB: 0 })
    expect(reviews[0].items.every(i => i.advice.label === 'Keep for now')).toBe(true)
    const [older] = results(activity, 60).reviews
    expect(older.suggestedKB).toBe(20)
    expect(older.items.every(i => i.advice.label === 'Suggested')).toBe(true)
    activity.apps['Google Chrome'].lastUsed = ago(4)
    expect(results(activity, 60).reviews[0]).toMatchObject({ ageDays: 4, suggestedKB: 0 })
  })
  it('excludes running apps, unknown usage, future dates and unavailable launch checks', () => {
    const { add, results } = fixture()
    add(code + '/Cache')
    const review = (running: boolean | null, lastUsed: number | null) =>
      results({ apps: { 'Visual Studio Code': { running, lastUsed } }, workspaces: [] }).reviews[0]
    expect(results(null).reviews[0].availableKB).toBe(0)
    expect(review(true, ago(120))).toMatchObject({ status: 'running', availableKB: 0, suggestedKB: 0 })
    expect(review(true, ago(120)).items[0].advice).toMatchObject({ label: 'Keep', detail: expect.stringContaining('Quit') })
    expect(review(false, null).items[0].advice.label).toBe('Check first')
    expect(review(false, null).status).toBe('unknown')
    expect(review(false, now + 1).suggestedKB).toBe(0)
    expect(review(null, ago(120)).suggestedKB).toBe(0)
    expect(review(false, ago(90)).suggestedKB).toBe(10)
  })
  it('removes running apps from search, filters and saved choices until they quit', () => {
    const { add, results } = fixture()
    const folder = add(code + '/Cache')
    const selected = new Set([folder.path])
    const reviews = (running: boolean) =>
      results({ apps: { 'Visual Studio Code': { running, lastUsed: ago(120) } }, workspaces: [] }).reviews
    const raw = reviews(true)
    for (const filter of ['all', 'selected', 'app', 'running']) {
      expect(visibleCacheGroups(raw, filter, 'code', selected)).toEqual([])
    }
    expect(selectableCacheGroups(raw)).toEqual([])
    expect(raw[0].items[0].blocked).toContain('Quit')
    expect(selectableCacheGroups(reviews(false))[0].items[0].entry).toEqual(folder)
  })

  it('measures only visible caches while preserving recent activity and sorting by selectable size', () => {
    const { add, results } = fixture()
    const selectable = add(chrome + '/Default/Cache', 110, 5)
    const blocked = add(chrome + '/Profile 2/Code Cache', 1, 500)
    add(code + '/Cache', 1, 20)
    const { reviews } = results({ apps: {
      'Google Chrome': { running: false, lastUsed: ago(120) },
      'Visual Studio Code': { running: false, lastUsed: ago(120) },
    }, workspaces: [] })
    const chromeGroup = reviews[0]
    const item = chromeGroup.items.find(i => i.entry.path === blocked.path)!
    item.blocked = 'Cache in use.'
    chromeGroup.availableKB -= blocked.sizeKB
    const groups = selectableCacheGroups(reviews)
    expect(groups.map(g => g.sizeKB)).toEqual([20, 5])
    expect(groups[1]).toMatchObject({ name: 'Google Chrome', status: 'recent', ageDays: 1, suggestedKB: 0 })
    expect(groups[1].items.map(i => i.entry.path)).toEqual([selectable.path])
    expect(visibleCacheGroups(reviews, 'app', 'Profile 2', new Set())).toEqual([])
    expect(visibleCacheGroups(reviews, 'selected', '', new Set([blocked.path]))).toEqual([])
    expect(chromeGroup.sizeKB).toBe(505)
  })

  it('keeps shared tools separate even if one project and all downloads appear old', () => {
    const { project, add, results } = fixture()
    project()
    add(home + '/.gradle/caches/8.3/transforms')
    add(home + '/.gradle/wrapper/dists/gradle-8.3-all')
    add(home + '/.npm/_npx')
    add(home + '/.npm/_cacache')
    const { reviews } = results()
    expect(reviews.map(g => g.type)).toEqual(['project', 'tool', 'tool'])
    for (const g of reviews.slice(1)) expect(g).toMatchObject({ status: 'shared', sizeKB: 20, suggestedKB: 0, olderSharedKB: 20 })
  })
  it('lists older shared archives separately from new items without recommending either', () => {
    const file = home + '/.gradle/jdks/gradle-19.zip'
    const collector = createCleanupCollector('macos', home, null, '/')
    collector.consider({ name: 'gradle-19.zip', path: file, sizeKB: 120, isDir: false })
    collector.consider({ name: 'modules-2', path: home + '/.gradle/caches/modules-2', sizeKB: 500, isDir: true, latestChange: ago(1) })
    const { sources } = cacheSources(collector.finish().manual, home)
    const index = createProjectIndex(new Map(), home, base, [])
    const review = (dates?: Map<string, number>) => reviewCaches(groupCaches(sources, index, null, dates), 90, now * 1000)[0]
    expect(review().olderSharedKB).toBe(0)
    expect(review(new Map([[file, ago(100)]]))).toMatchObject({ ageDays: 1, sizeKB: 620, suggestedKB: 0, olderSharedKB: 120 })
  })
  it('preserves protections and limits recommendation totals to unblocked cache paths', () => {
    const { project, add, results } = fixture()
    const mixed = project()
    add(mixed.path + '/secret.key', 120, 4, false)
    add(root + '/android/.cxx', 119, 25)
    const [review] = results().reviews
    expect(review).toMatchObject({ sizeKB: 75, availableKB: 25, suggestedKB: 25 })
    expect(review.items.find(i => i.entry.path === mixed.path)?.blocked).toBeTruthy()
    expect(review.items.map(i => i.advice.tone)).toEqual(['suggested', 'keep'])
  })
  it('unknown ownership, missing project dates and partial or cancelled scans never yield suggestions', () => {
    const { project, add, results } = fixture()
    const candidate = project()
    add('/Users/sample/Unknown/android/.cxx')
    const problem = (path: string) => results(undefined, 90, { complete: false, issueCount: 1 },
      [{ code: 'permission-denied', path, message: 'Denied' } as ScanIssue])
    expect(problem('/Users/sample/Elsewhere').reviews[0].suggestedKB).toBe(50)
    expect(problem(root + '/src').reviews.every(g => !g.suggestedKB)).toBe(true)
    expect(problem(candidate.path + '/unreadable').reviews.find(g => g.root === root)?.availableKB).toBe(0)
    expect(results(undefined, 90, { cancelled: true }).reviews.every(g => !g.suggestedKB)).toBe(true)
    candidate.latestChange = 0
    expect(results().reviews.every(g => !g.suggestedKB)).toBe(true)
  })
})
