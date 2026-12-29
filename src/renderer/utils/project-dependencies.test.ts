import { describe, expect, it } from 'vitest'
import type { ScanIssue, ScanSummaryV1 } from '../../shared/contracts'
import type { DiskEntry } from '../types'
import { normalizeUiPath, pathParent } from './path'
import { createProjectIndex, groupDependencies, reviewProjects } from './project-dependencies'
import { compactScanBatch } from '../../main/scan-event-buffer'
import { ScanTree } from './scan-tree'

const now = 1_900_000_000
const ago = (d: number) => now - d * 86400
const home = '/Users/dev'
const base = home + '/Development'
const repo = base + '/Demo'
const summary: ScanSummaryV1 = {
  protocolVersion: 1, event: 'summary', scanId: 'run', rootId: 'root', complete: true, cancelled: false,
  issueCount: 0, entryCount: 12, rootsCompleted: 1, rootsRequested: 1, fatalError: null,
  securityAnalysis: 'disabled', suspiciousCount: 0,
}

function fixture() {
  const tree = new Map<string, DiskEntry[]>()
  function add(path: string, isDir = false, latestChange = ago(100), sizeKB = 4) {
    const name = path.split(/[\\/]/).pop()!
    const item: DiskEntry = { path, name, isDir, sizeKB, latestChange: isDir ? latestChange : undefined }
    const parent = pathParent(path)
    if (!tree.has(parent)) tree.set(parent, [])
    tree.get(parent)!.push(item)
    if (isDir && !tree.has(normalizeUiPath(path))) tree.set(normalizeUiPath(path), [])
    return item
  }
  const dir = (path: string, changed = ago(100), sizeKB = 16) => add(path, true, changed, sizeKB)
  const file = (path: string) => add(path)
  function project(path = repo, changed = ago(100)) {
    dir(path, changed)
    dir(path + '/.git')
    file(path + '/package.json')
    file(path + '/package-lock.json')
    return dir(path + '/node_modules', changed, 200)
  }
  const review = (entries: DiskEntry[], options: Partial<ScanSummaryV1> = {}, issues: ScanIssue[] = [], days = 90) =>
    reviewProjects(groupDependencies(entries, tree, home, { ...summary, ...options }, issues), days, now * 1000)
  return { dir, file, project, review, tree }
}

describe('Smart Clean developer projects', () => {
  it('gives AI the selected item’s coverage without assuming the disk scan is complete', () => {
    const { tree, dir, file } = fixture()
    const folder = dir(base)
    const code = file(base + '/index.ts')
    const gap = { code: 'permission-denied' as const, message: 'Operation not permitted', path: '/System/Library/locked' }
    const partial = { ...summary, complete: false, issueCount: 1 }
    const checks = createProjectIndex(tree, home, partial, [gap])
    expect(checks.checkedItem(folder)).toBe(true)
    expect(checks.checkedItem(code)).toBe(true)
    expect(checks.checkedItem({ ...code, path: home + '/unscanned.txt' })).toBe(false)
    expect(createProjectIndex(tree, home, partial, [{ ...gap, path: base + '/private' }]).checkedItem(folder)).toBe(false)
    expect(createProjectIndex(tree, home, partial, [{ ...gap, path: base }]).checkedItem(code)).toBe(false)
    expect(createProjectIndex(tree, home, partial, []).checkedItem(code)).toBe(false)
    expect(createProjectIndex(tree, home, { ...summary, cancelled: true }, []).checkedItem(code)).toBe(false)
  })

  it('shows inactive packages before larger active projects and sorts ties by size', () => {
    const { project, dir, review } = fixture()
    const recent = project(repo, ago(1))
    recent.sizeKB = 900
    const old = project(base + '/Older')
    const small = dir(repo + '/__pycache__', ago(1), 2)
    const results = review([old, small, recent])
    expect(results.map(p => p.sizeKB)).toEqual([200, 902])
    expect(results.map(p => p.priority)).toEqual(['check', 'keep'])
    expect(results[1].items.map(i => i.entry.sizeKB)).toEqual([900, 2])
    expect(results[1].status).toBe('recent')
    expect(results[1].cacheKB + results[1].reinstallKB).toBe(0)
  })
  it('keeps large tool-managed packages below smaller items a user can review', () => {
    const { project, dir, file, review } = fixture()
    const dep = project(repo)
    const child = dir(dep.path + '/nested/node_modules', ago(100), 3000)
    file(repo + '/main.py')
    const cache = dir(repo + '/__pycache__', ago(100), 8)
    file(cache.path + '/main.cpython-311.pyc')
    const [group] = review([child, dep, cache])
    expect(group.items.map(i => i.kind)).toEqual(['bytecode', 'locked', 'managed'])
    expect(group.priority).toBe('suggested')
    expect(group.caches).toEqual([cache])
    expect(group.reinstall).toEqual([dep])
  })

  it('groups a multi-package checkout under Git and keeps native paths and sizes', () => {
    const { project, dir, file, review } = fixture()
    const top = project()
    const app = repo + '/apps/web'
    dir(repo + '/apps')
    dir(app)
    file(app + '/package.json')
    file(app + '/yarn.lock')
    const web = dir(app + '/node_modules')
    const [p, ...extra] = review([web, top])
    expect(extra).toHaveLength(0)
    expect(p).toMatchObject({ root: repo, marker: 'Git', status: 'idle', ageDays: 100, sizeKB: 216, reinstallKB: 216, cacheKB: 0 })
    expect(p.reinstall.map(e => e.path)).toEqual([top.path, web.path])
    expect(p.reinstall.some(e => e.path === repo)).toBe(false)
  })

  it('uses a direct scan root with a .git worktree file and does not require a root entry', () => {
    const { file, dir, review } = fixture()
    file(repo + '/.git')
    const deps = dir(repo + '/node_modules')
    const [p] = review([deps], { rootChanges: { [repo]: ago(90) } })
    expect(p).toMatchObject({ marker: 'Git', ageDays: 90, status: 'idle', reinstallKB: 0 })
    expect(p.items[0].kind).toBe('manual')
  })

  it('distinguishes same-name projects and does not recommend the recently edited one', () => {
    const { project, review } = fixture()
    const recent = project(base + '/Another/Demo', ago(2))
    const old = project(repo, ago(90))
    const result = review([recent, old])
    expect(result.map(p => p.name)).toEqual(['Demo', 'Demo'])
    expect(result.map(p => [p.id, p.reinstallKB])).toEqual([[repo, 200], [base + '/Another/Demo', 0]])
    expect(review([old], {}, [], 180)[0].reinstall).toEqual([])
  })

  it('keeps nested installs and Python libraries under their owner without making a recommendation', () => {
    const { project, dir, file, review } = fixture()
    project()
    const installed = repo + '/node_modules/pkg'
    dir(installed)
    file(installed + '/package.json')
    file(installed + '/package-lock.json')
    const inner = dir(installed + '/node_modules')
    const pkg = repo + '/.venv/lib/python3.12/site-packages/lib'
    file(pkg + '/main.py')
    const bytecode = dir(pkg + '/__pycache__')
    file(bytecode.path + '/main.cpython-312.pyc')
    const results = review([inner, bytecode])
    expect(results).toHaveLength(1)
    expect(results[0].root).toBe(repo)
    expect(results[0].items.map(i => i.kind)).toEqual(['managed', 'managed'])
    expect(results[0].reinstallKB + results[0].cacheKB).toBe(0)
  })

  it('offers only bytecode with matching source and no mixed or shared contents', () => {
    const { project, dir, file, review } = fixture()
    project()
    const src = repo + '/src'
    dir(src)
    const cache = dir(src + '/__pycache__')
    const pyc = file(cache.path + '/script.cpython-311.opt-1.pyc')
    expect(review([cache])[0].cacheKB).toBe(0)
    file(src + '/script.py')
    expect(review([cache])[0].caches).toEqual([cache])
    pyc.hardlinkDuplicate = true
    expect(review([cache])[0].cacheKB).toBe(0)
    pyc.hardlinkDuplicate = false
    file(cache.path + '/custom.dat')
    expect(review([cache])[0].cacheKB).toBe(0)
  })

  it('requires an appropriate manifest, one lockfile and a real Python environment', () => {
    const { project, dir, file, review } = fixture()
    const node = project()
    file(repo + '/pnpm-lock.yaml')
    const env = dir(repo + '/.venv')
    file(repo + '/pyproject.toml')
    file(repo + '/uv.lock')
    const ios = repo + '/ios'
    dir(ios)
    file(ios + '/Podfile')
    file(ios + '/Podfile.lock')
    const pods = dir(ios + '/Pods')
    expect(review([node, env, pods])[0].reinstall).toEqual([pods])
    file(env.path + '/pyvenv.cfg')
    expect(review([node, env])[0].reinstall).toEqual([env])
    file(repo + '/poetry.lock')
    expect(review([env])[0].reinstall).toEqual([])
  })

  it('never infers inactivity from missing evidence, a cancelled scan, or future dates', () => {
    const { project, review, dir } = fixture()
    for (const time of [0, now + 1]) {
      const dep = project(base + '/Test' + time, time)
      expect(review([dep])[0]).toMatchObject({ status: 'unknown', reinstallKB: 0 })
    }
    const node = project()
    expect(review([node], { cancelled: true })[0].status).toBe('unknown')
    expect(review([node], { complete: false, issueCount: 1 })[0].status).toBe('unknown')
    expect(review([dir(home + '/Downloads/tmp/node_modules')])[0].root).toBeNull()
  })

  it('scopes a read error to the correct project, without prefix collisions', () => {
    const { project, review } = fixture()
    const one = project(), two = project(repo + 'Old')
    const groups = review([one, two], { complete: false, issueCount: 1 },
      [{ path: repo + '/src/private', code: 'permission-denied', message: 'denied' }])
    expect(groups.find(g => g.root === repo)?.status).toBe('unknown')
    expect(groups.find(g => g.root === repo + 'Old')?.reinstall).toEqual([two])
  })

  it('preserves original Windows filesystem casing and uses normalized lookups', () => {
    const { dir, file, review } = fixture()
    const base = 'C:\\Users\\Sam\\Development\\Demo'
    dir(base)
    file(base + '\\package.json')
    file(base + '\\pnpm-lock.yaml')
    const modules = dir(base + '\\node_modules')
    const [p] = review([modules])
    expect(p.root).toEqual(base)
    expect(p.reinstall[0].path).toBe(modules.path)
  })

  it('keeps folder activity through compact sibling rows and skips timestamps on files', () => {
    const batch = compactScanBatch('id', ['a', 'b', 'c'].map((name, i) => ({
      protocolVersion: 1, event: 'entry', scanId: 'id', rootId: 'r', name, path: repo + '/' + name,
      sizeKB: 4, allocatedBytes: 4096, hardlinkDuplicate: false, device: null, inode: null,
      isDir: i < 2, latestChange: i < 2 ? ago(i) : undefined,
    })))
    const tree = new ScanTree()
    for (const row of batch.events) if (Array.isArray(row)) tree.add(row)
    expect(tree.finish().get(repo)?.map(e => e.latestChange)).toEqual([ago(0), ago(1), undefined])
  })
})
