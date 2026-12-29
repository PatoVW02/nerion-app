import { describe, expect, it } from 'vitest'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import type { CacheReferences } from '../../shared/cache-references'
import { createProjectIndex } from './project-dependencies'
import { cacheSources, groupCaches, reviewCaches, visibleCacheGroups } from './cache-groups'
import { sharedReview } from './shared-cache-review'
import { pathParent } from './path'
import { createCleanupCollector } from '../../shared/cleanup-candidates'

const home = '/Users/test'
const folder = home + '/Development'
const repo = folder + '/Demo'
const dist = home + '/.gradle/wrapper/dists/'
const now = Date.now()
const ago = (days: number) => Math.floor(now / 1000) - days * 86400

function fixture() {
  const tree = new Map<string, DiskEntry[]>()
  function add(path: string, dir = true, days = 120) {
    const parent = pathParent(path)
    if (!tree.has(parent)) tree.set(parent, [])
    const entry = { name: path.split('/').pop()!, path, isDir: dir, sizeKB: 200, latestChange: dir ? ago(days) : undefined }
    tree.get(parent)!.push(entry)
    if (dir && !tree.has(path)) tree.set(path, [])
    return entry
  }
  add(folder, true, 1)
  add(repo, true, 19)
  add(repo + '/.git')
  const wrapper = add(repo + '/gradle-wrapper.properties', false)
  function download(v: string, complete = true) {
    const entry = add(dist + 'gradle-' + v + '-bin')
    const bucket = add(entry.path + '/identifier')
    add(bucket.path + '/gradle-' + v)
    add(bucket.path + '/' + entry.name + '.zip.' + (complete ? 'ok' : 'part'), false)
    return entry
  }
  const summary = { scanId: 'scan', complete: true, cancelled: false, issueCount: 0 } as ScanSummaryV1
  const data: CacheReferences = { scanId: 'scan', checked: 1, incomplete: false,
    references: [{ path: wrapper.path, tool: 'gradle', version: '8.11.1' }] }
  function build() {
    const index = createProjectIndex(tree, home, summary, [])
    const scan = createCleanupCollector('macos', home, null, '/')
    for (const [parent, rows] of tree) scan.considerFolder(parent, rows)
    const { sources } = cacheSources(scan.finish().manual, home)
    const survey = sharedReview(index, home, data)
    return { index, survey, groups: groupCaches(sources, index, null, undefined, survey) }
  }
  return { add, download, data, summary, build, tree }
}

describe('shared cache decisions', () => {
  it('checks projects regardless of cache age and keeps filtered totals within their scope', () => {
    const { add, download, build } = fixture()
    const fresh = add(home + '/.gradle/caches/8.11.1/transforms', true, 1)
    fresh.sizeKB = 2500000
    const old = download('8.11.1')
    const unmatched = download('8.4')
    download('8.5', false)
    const { groups } = build()
    const reviews = reviewCaches(groups, 90, now)
    const [g] = reviews
    expect(g).toMatchObject({ olderSharedKB: 600, olderLinkedKB: 200, suggestedKB: 0, reviewFirstKB: 200 })
    expect(g.items.map(i => i.advice.tone)).toEqual(['check', 'check', 'keep', 'keep'])
    const linked = g.items.find(i => i.entry === fresh)!
    expect(linked.advice).toMatchObject({ label: 'Keep for active projects',
      detail: expect.stringContaining('1 recently changed project lists Gradle 8.11.1.') })
    const view = (filter: string) => visibleCacheGroups(reviews, filter, '', new Set([unmatched.path]))[0]
    expect(view('all')).toMatchObject({ amount: 2500600, linkedKB: 2500200 })
    expect(view('linked').items.map(i => i.entry)).toEqual([fresh, old])
    expect(view('olderLinked').items.map(i => i.entry)).toEqual([old])
    expect(view('older')).toMatchObject({ amount: 600, linkedKB: 200 })
    expect(view('uncertain')).toMatchObject({ amount: 200, linkedKB: 0 })
    expect(view('selected')).toMatchObject({ amount: 200, linkedKB: 0 })
    expect(view('first').items[0].advice.label).toBe('Check first')
    expect(view('uncertain').items[0].advice.label).toBe('Check first')
    const short = reviewCaches(groups, 14, now)
    expect(visibleCacheGroups(short, 'linked', '', new Set())).toEqual([])
    expect(short[0].items[0].advice.label).toBe('Check first')
    expect(linked.active).toHaveLength(1)
  })

  it('explains possible links without claiming a version match or a running build', () => {
    const { add, build } = fixture()
    add(home + '/.gradle/caches/modules-2', true, 1)
    const [group] = reviewCaches(build().groups, 30, now)
    const [item] = group.items
    expect(item.advice.label).toBe('Keep for active projects')
    expect(item.advice.detail).toContain('project may need these files')
    expect(item.advice.detail).not.toContain('lists')
    expect(item.advice.detail).toContain('offline')
    expect(group.suggestedKB).toBe(0)
  })

  it('partitions older caches without inflating cleanup totals or dropping a reference when the window changes', () => {
    const { download, build } = fixture()
    const used = download('8.11.1'), candidate = download('9.8.1'), partial = download('8.14.3', false)
    const { groups } = build()
    const [g] = reviewCaches(groups, 30, now)
    expect(g).toMatchObject({ olderSharedKB: 600, olderLinkedKB: 200, reviewFirstKB: 200, suggestedKB: 0 })
    expect(g.olderLinked[0].entry.path).toBe(used.path)
    expect(g.reviewFirst[0].entry.path).toBe(candidate.path)
    expect(g.items.find(i => i.entry === partial)?.evidence?.kind).toBe('unknown')
    const [short] = reviewCaches(groups, 14, now)
    expect(short.olderLinkedKB).toBe(0)
    expect(short.items.find(i => i.entry === used)?.evidence?.kind).toBe('pinned')
    expect(short.reviewFirstKB).toBe(200)
    expect(reviewCaches(groups, 180, now)[0].reviewFirstKB).toBe(0)
  })
  it('guards against missing project coverage, stale surveys, cancelled scans, unparsed pins and unrelated cache shapes', () => {
    const { download, data, build, summary, tree } = fixture()
    const item = download('9.8.1')
    const unknown = () => expect(build().survey.forItem('Gradle', item).kind).not.toBe('unmatched')
    data.incomplete = true
    unknown()
    data.incomplete = false
    data.scanId = 'previous'
    unknown()
    data.scanId = 'scan'
    summary.cancelled = true
    unknown()
    summary.cancelled = false
    data.references[0].version = undefined
    unknown()
    data.references[0].version = '8.11.1'
    tree.delete(home)
    unknown()
  })
  it('keeps unreferenced downloads manual if a different workspace has inaccessible paths', () => {
    const { download, data, summary, tree } = fixture()
    const item = download('9.8.1')
    const check = (path: string) => {
      const index = createProjectIndex(tree, home, { ...summary, complete: false, issueCount: 1 },
        [{ path, code: 'permission-denied', message: 'unreadable' }])
      return sharedReview(index, home, data).forItem('Gradle', item).kind
    }
    expect(check(home + '/Projects/Hidden')).toBe('unknown')
    expect(check(home + '/Documents/Locked')).toBe('unknown')
    expect(check('/System/Locked')).toBe('unmatched')
  })
  it('matches React Native and Hermes versions and treats unpinned projects conservatively', () => {
    const { add, data, build } = fixture()
    const lock = add(repo + '/Podfile.lock', false)
    data.references.push({ tool: 'react', version: '0.88.1', path: lock.path },
      { tool: 'hermes', version: '260318099.0.5', path: lock.path })
    const dir = home + '/Library/Caches/ReactNative/'
    const rn = add(dir + 'reactnative-dependencies-0.88.1-release.tar.gz', false)
    const engine = add(dir + 'hermes-ios-260318099.0.5-debug.tar.gz', false)
    const old = add(dir + 'reactnative-core-0.87.1-debug.tar.gz', false)
    const { survey } = build()
    expect(survey.forItem('React Native', rn).kind).toBe('pinned')
    expect(survey.forItem('React Native', engine).kind).toBe('pinned')
    expect(survey.forItem('React Native', old).kind).toBe('unmatched')
    data.references.push({ tool: 'react', path: lock.path })
    expect(build().survey.forItem('React Native', old).kind).toBe('related')
  })
  it('treats Robolectric, matching Java targets and DevTools as possible links without guessing PyInstaller use', () => {
    const { add, build, data } = fixture()
    const file = add(repo + '/build.gradle.kts', false)
    data.references.push({ tool: 'robolectric', path: file.path }, { tool: 'java', version: '17', path: file.path },
      { tool: 'react', version: '0.88.1', path: file.path }, { tool: 'python', path: file.path })
    const dot = add(home + '/Library/Caches/dotslash/10')
    add(dot.path + '/tool')
    add(dot.path + '/tool/React Native DevTools.app')
    const jdk = add(home + '/.gradle/jdks/OpenJDK17U-jdk_aarch64.tar.gz', false)
    const { survey } = build()
    expect(survey.forItem('Gradle', jdk).reason).toContain('Java 17')
    for (const e of [survey.forItem('DotSlash', dot), survey.forItem('Gradle', jdk), survey.forItem('Robolectric', dot)]) {
      expect(e.kind).toBe('related')
      expect(e.matches[0].owner.root).toBe(repo)
    }
    expect(survey.forItem('PyInstaller', dot).kind).toBe('unknown')
  })
  it('does not assign every JDK download to every Gradle project', () => {
    const { add, build, data } = fixture()
    const file = add(repo + '/build.gradle.kts', false)
    data.references.push({ tool: 'java', version: '21', path: file.path })
    const installer = (v: string) => add(home + '/.gradle/jdks/' + v + '.tar.gz', false)
    const { survey } = build()
    expect(survey.forItem('Gradle', installer('OpenJDK17U-jdk_aarch64')).kind).toBe('unknown')
    expect(survey.forItem('Gradle', installer('jdk-any')).kind).toBe('unknown')
    expect(survey.forItem('Gradle', installer('jdk-21.0.4')).reason).toContain('Java 21')
  })
  it('separates verified generated files from downloads, active links and automatic cleanup', () => {
    const { add, download, build, data } = fixture()
    const py = add(home + '/Library/Application Support/pyinstaller/bincache00py31264bit')
    const part = download('8.14.3', false)
    data.origins = [
      { kind: 'pyinstaller', path: py.path, changed: ago(120), python: '3.12', arch: 'arm64', binaries: 242,
        libraries: ['Polars', 'ONNX Runtime', 'XGBoost'], activity: 'idle' },
      { kind: 'gradle-part', path: part.path, changed: ago(120), version: '8.14.3', activity: 'idle' },
    ]
    const groups = () => reviewCaches(build().groups, 30, now)
    const checks = () => visibleCacheGroups(groups(), 'uncertain', '', new Set())
    expect(checks().map(g => g.amount)).toEqual([200, 200])
    expect(checks().every(g => g.priority === 'check' && g.items[0].evidence?.kind === 'generated')).toBe(true)
    expect(visibleCacheGroups(groups(), 'all', '', new Set()).flatMap(g => g.items)).toHaveLength(2)
    expect(groups().every(g => !g.suggestedKB && !g.reviewFirstKB && !g.olderLinkedKB)).toBe(true)
    expect(reviewCaches(build().groups, 180, now).every(g => !g.olderSharedKB)).toBe(true)
    expect(build().survey.forItem('PyInstaller', py).reason).toContain('Polars')
    data.incomplete = true
    expect(groups().every(g => g.items[0].evidence?.kind !== 'generated')).toBe(true)
    data.incomplete = false
    data.references.push({ path: repo + '/project.spec', tool: 'pyinstaller' })
    data.references[0].version = '8.14.3'
    expect(groups().every(g => g.olderLinkedKB === 200)).toBe(true)
    expect(checks()).toHaveLength(0)
    data.references.pop()
    data.references.push({ path: repo + '/requirements.txt', tool: 'python', libraries: ['Polars', 'XGBoost'] })
    expect(build().survey.forItem('PyInstaller', py).kind).toBe('related')
    data.references[1].libraries = ['Polars']
    expect(build().survey.forItem('PyInstaller', py).kind).toBe('generated')
    data.origins[0].activity = 'open'
    data.origins[1].activity = 'unknown'
    expect(groups().every(g => !g.availableKB && g.items.every(i => !!i.blocked))).toBe(true)
    data.origins[0].activity = 'idle'
    data.origins[0].changed = ago(1)
    expect(build().survey.forItem('PyInstaller', py).blocked).toContain('changed')
    data.scanId = 'old'
    expect(build().survey.forItem('PyInstaller', py).kind).toBe('unknown')
  })
  it('never promotes a cache containing protected data or a partial file list', () => {
    const { add, download, build, summary } = fixture()
    const item = download('9.8.1')
    add(item.path + '/identifier/gradle-9.8.1/secret.key', false)
    expect(reviewCaches(build().groups, 30, now)[0]).toMatchObject({ availableKB: 0, reviewFirstKB: 0 })
    summary.complete = false
    expect(build().survey.coverage).not.toBe('checked')
  })
})
