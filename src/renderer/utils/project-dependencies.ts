import { byEntrySize, byPriority, bySize, type CleanupPriority } from './cleanup-order'
import type { DiskEntry, ScanIssue, ScanSummaryV1 } from '../types'
import { isSameOrDescendantPath, normalizeUiPath, pathParent } from './path'

export const DEFAULT_IDLE_DAYS = 90
export const IDLE_OPTIONS = [14, 30, 60, 90, 180, 365]
const DAY_SECONDS = 86_400
const MANAGED = /\/(?:node_modules|\.venv|venv|__pycache__|\.tox|\.stack-work|bower_components|pods|site-packages|dist-packages|\.pnpm|\.yarn|\.npm|\.cache|\.conda|\.pyenv|\.rustup|\.cargo|\.gradle|\.vscode|\.codex|\.claude|\.local\/share\/(?:uv|pnpm|pipx|virtualenvs)|\.virtualenvs|\.cursor|\.windsurf|\.vscode-insiders|\.bun-install|\.pnpm-store|\.ollama|\.cache-loader|\.volta|\.opencode|\.antigravity|\.miniconda\d*|(?:mini|ana)conda\d*|\.git|\.nvm|\.bun|\.asdf|\.rbenv|\.gem|\.swiftpm|\.build|\.dart_tool|\.pub-cache|DerivedData|SourcePackages|Library\/Caches|Library\/Developer|Library\/Containers|Library\/Application Support|AppData)(?:\/|$)/i
const MANIFESTS = new Set([
  'package.json', 'pyproject.toml', 'pipfile', 'requirements.txt', 'setup.py', 'setup.cfg',
  'podfile', 'package.swift', 'cargo.toml', 'go.mod', 'pom.xml', 'stack.yaml', 'bower.json',
  'settings.gradle', 'settings.gradle.kts', 'pubspec.yaml', 'mix.exs', 'gemfile', 'tox.ini',
])
const WORKSPACES = new Set(['pnpm-workspace.yaml', 'lerna.json', 'nx.json', 'turbo.json'])

export type DependencyKind = 'bytecode' | 'locked' | 'manual' | 'managed'
export interface DependencyItem {
  entry: DiskEntry
  kind: DependencyKind
  reason: string
}
export interface DependencyProject {
  id: string
  root: string | null
  name: string
  marker: string | null
  items: DependencyItem[]
  sizeKB: number
  changed: number | null
  activityProblem?: string
}
export interface ProjectReview extends DependencyProject {
  ageDays: number | null
  status: 'idle' | 'recent' | 'unknown'
  priority: CleanupPriority
  caches: DiskEntry[]
  reinstall: DiskEntry[]
  cacheKB: number
  reinstallKB: number
}

type Folder = { key: string; marker: string; priority: number }
type Tree = ReadonlyMap<string, readonly DiskEntry[]>

function markerFor(key: string, entries: readonly DiskEntry[]): Folder | undefined {
  let best: Folder | undefined
  for (const item of entries) {
    const name = item.name.toLowerCase()
    // A worktree may have a .git file instead of a directory.
    if (name === '.git') return { key, marker: 'Git', priority: 3 }
    if (!item.isDir && WORKSPACES.has(name)) best = { key, marker: item.name, priority: 2 }
    if (!best && ((!item.isDir && MANIFESTS.has(name)) ||
      (item.isDir && /\.(xcodeproj|xcworkspace)$/i.test(name)))) {
      best = { key, marker: item.name, priority: 1 }
    }
  }
  return best
}

function parentName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

function evidence(entry: DiskEntry, tree: Tree, managed: boolean, siblings: Map<string, DiskEntry>): DependencyItem {
  const manual = (reason: string): DependencyItem => ({ entry, kind: 'manual', reason })
  if (managed) return {
    entry, kind: 'managed',
    reason: 'An installed tool may use these files. Manage them in that tool.',
  }
  const name = entry.name.toLowerCase()
  const files = tree.get(normalizeUiPath(entry.path)) ?? []
  const has = (n: string) => {
    const file = siblings.get(n)
    return file && !file.isDir && file.sizeKB > 0
  }
  const locked = (lock: string, tool: string): DependencyItem => ({
    entry, kind: 'locked',
    reason: lock + ' found. Check for changes and make sure you can get the packages again with ' + tool + '.',
  })
  if (name === '__pycache__') {
    const reproducible = files.length > 0 && files.every(file => {
      const match = /^(.+)\.(?:cpython-\d+[a-z]*|pypy\d+)(?:\.opt-\d+)?\.pyc$/.exec(file.name)
      return !file.isDir && !file.hardlinkDuplicate && match && has(match[1] + '.py')
    })
    if (reproducible) return { entry, kind: 'bytecode', reason: 'The original Python files are here. Python can make these files again the next time it uses the code.' }
    return manual('Some original files may be missing, shared or mixed with other files. Keep this folder until you’ve checked it.')
  }
  if (name === 'node_modules' && has('package.json')) {
    const locks = [['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['yarn.lock', 'Yarn'],
      ['pnpm-lock.yaml', 'pnpm'], ['bun.lock', 'Bun'], ['bun.lockb', 'Bun']].filter(([lock]) => has(lock))
    if (locks.length === 1) return locked(locks[0][0], locks[0][1])
    if (locks.length > 1) return manual('Several files list package versions. Check which tool the project uses to install them.')
  }
  if (name === 'pods' && has('Podfile') && has('Podfile.lock')) return locked('Podfile.lock', 'CocoaPods')
  if ((name === 'venv' || name === '.venv') && files.some(f => !f.isDir && f.name === 'pyvenv.cfg')) {
    const locks = [['uv.lock', 'uv', 'pyproject.toml'], ['poetry.lock', 'Poetry', 'pyproject.toml'],
      ['Pipfile.lock', 'Pipenv', 'Pipfile']].filter(([lock]) => has(lock))
    if (locks.length === 1 && has(locks[0][2])) return locked(locks[0][0], locks[0][1])
    if (locks.length > 1) return manual('Several files list package versions. Check which tool the project uses to install them.')
  }
  return manual('Nerion couldn’t tell how to get these files back. Check the project’s setup instructions.')
}

export type ProjectOwner = Omit<DependencyProject, 'items' | 'sizeKB'>

/** Shared lookup for dependency folders, project build caches and Xcode workspace links. */
export function createProjectIndex(
  tree: Tree, home: string | null, summary: ScanSummaryV1 | null, issues: readonly ScanIssue[],
) {
  const homeKey = home ? normalizeUiPath(home) : null
  const roots = new Map(Object.entries(summary?.rootChanges ?? {}).map(([p, time]) => [normalizeUiPath(p), time]))
  const markers = new Map<string, Folder | null>()
  const directories = new Map<string, Map<string, DiskEntry>>()
  function findDirectory(key: string) {
    const parent = pathParent(key)
    let byName = directories.get(parent)
    if (!byName) {
      byName = new Map()
      for (const item of tree.get(parent) ?? []) {
        if (item.isDir) byName.set(normalizeUiPath(item.path), item)
      }
      directories.set(parent, byName)
    }
    return byName.get(key)
  }
  const incomplete = !summary || summary.cancelled || !!summary.fatalError ||
    (!summary.complete && (!issues.length || issues.length !== summary.issueCount)) ||
    issues.some(i => i.code === 'invalid-event')
  const unavailable = issues.map(issue => normalizeUiPath(issue.path))
  function isPartial(key: string) {
    return incomplete || unavailable.some(p => isSameOrDescendantPath(p, key) || isSameOrDescendantPath(key, p))
  }
  const owners = new Map<string, ProjectOwner>()
  function resolve(path: string) {
    const parent = pathParent(path)
    // Ignore library manifests shipped *inside* a dependency. Resolve the
    // enclosing checkout instead. Never cross a gap in the scanned tree.
    const boundary = MANAGED.exec(parent)
    let cursor = boundary ? parent.slice(0, boundary.index) : parent
    let owner: Folder | null = null
    while (cursor && cursor !== homeKey && cursor !== pathParent(cursor) && tree.has(cursor)) {
      if (!markers.has(cursor)) markers.set(cursor, markerFor(cursor, tree.get(cursor)!) ?? null)
      const found = markers.get(cursor)
      if (found && (!owner || found.priority > owner.priority)) owner = found
      if (owner?.priority === 3) break
      cursor = pathParent(cursor)
    }
    const id = owner?.key ?? (boundary ? 'managed' : 'unassigned')
    let project = owners.get(id)
    if (!project) {
      const root = owner?.key ?? null
      const native = root ? findDirectory(root) : null
      const latest = root ? roots.get(root) ?? native?.latestChange : undefined
      const partial = root && isPartial(root)
      const activityProblem = !root ? 'Nerion couldn’t match this folder to a project.'
        : partial ? 'Nerion couldn’t check the whole project. Scan it again before choosing folders.'
        : !Number.isSafeInteger(latest) || !latest || latest < 0 ? 'Nerion couldn’t tell when this project last changed. Scan again.'
        : undefined
      const nativeRoot = root ? native?.path ?? path.slice(0, root.length) : null
      project = {
        id, root: nativeRoot,
        name: nativeRoot ? parentName(nativeRoot.replace(/\\/g, '/')) : boundary ? 'Other managed folders' : 'Folders with no known project',
        marker: owner?.marker ?? null, activityProblem,
        changed: activityProblem ? null : latest ?? null,
      }
      owners.set(id, project)
    }
    return { project, managed: !!boundary }
  }
  return {
    resolve, isPartial, scanId: summary?.scanId,
    // An unrelated locked folder doesn't reduce the evidence for this item.
    // Info can also open leftovers or findings outside the scanned locations.
    checkedItem: (entry: DiskEntry) => {
      const key = normalizeUiPath(entry.path)
      if (isPartial(key)) return false
      if (entry.isDir && roots.has(key)) return true
      return tree.get(pathParent(key))?.some(item =>
        item.path === entry.path && item.isDir === entry.isDir) ?? false
    },
    hasDirectory: (path: string) => !!findDirectory(normalizeUiPath(path)),
    children: (path: string) => tree.get(normalizeUiPath(path)) ?? [],
    covers: (path: string) => {
      const key = normalizeUiPath(path)
      const newest = roots.get(key) ?? findDirectory(key)?.latestChange
      return !!newest && newest > 0 && !isPartial(key)
    },
  }
}

/** Classify only candidates already admitted by the shared storage protections.
 * Look up ancestors in the scan, never open project files or run Git. */
export function groupDependencies(
  entries: readonly DiskEntry[], tree: Tree, home: string | null,
  summary: ScanSummaryV1 | null, issues: readonly ScanIssue[],
  index = createProjectIndex(tree, home, summary, issues),
): DependencyProject[] {
  const listing = new Map<string, Map<string, DiskEntry>>()
  const children = (key: string) => {
    let byName = listing.get(key)
    if (!byName) {
      byName = new Map((tree.get(key) ?? []).map(e => [e.name, e]))
      listing.set(key, byName)
    }
    return byName
  }
  const groups = new Map<string, DependencyProject>()
  const empty = new Map<string, DiskEntry>()
  for (const entry of entries) {
    const { project: owner, managed } = index.resolve(entry.path)
    let project = groups.get(owner.id)
    if (!project) {
      project = { ...owner, sizeKB: 0, items: [] }
      groups.set(owner.id, project)
    }
    const item = evidence(entry, tree, managed, managed ? empty : children(pathParent(entry.path)))
    project.items.push(item)
    project.sizeKB += entry.sizeKB
  }
  return [...groups.values()]
}

export function dependencyPriority(status: ProjectReview['status'], item?: DependencyItem): CleanupPriority {
  if (!item || status === 'recent' || item.kind === 'managed') return 'keep'
  return status === 'idle' && item.kind === 'bytecode' ? 'suggested' : 'check'
}

export function byProjectPriority(a: ProjectReview, b: ProjectReview) {
  return byPriority(a.priority, b.priority) || bySize(a, b)
}

const sum = (entries: DiskEntry[]) => entries.reduce((total, entry) => total + entry.sizeKB, 0)
export function reviewProjects(groups: DependencyProject[], days: number, now = Date.now()): ProjectReview[] {
  const reviews = groups.map((group): ProjectReview => {
    const elapsed = group.changed === null ? -1 : Math.floor(now / 1000) - group.changed
    const ageDays = elapsed < 0 ? null : Math.floor(elapsed / DAY_SECONDS)
    const status = ageDays === null ? 'unknown' : ageDays >= days ? 'idle' : 'recent'
    const items = [...group.items].sort((a, b) => byPriority(dependencyPriority(status, a), dependencyPriority(status, b)) || byEntrySize(a, b))
    const byType = (kind: DependencyKind) =>
      status === 'idle' ? items.filter(i => i.kind === kind).map(i => i.entry) : []
    const caches = byType('bytecode')
    const reinstall = byType('locked')
    return {
      ...group, items, priority: dependencyPriority(status, items[0]), status, ageDays, caches, reinstall, cacheKB: sum(caches), reinstallKB: sum(reinstall),
      activityProblem: group.activityProblem ?? (ageDays === null ? 'The last change is dated in the future.' : undefined),
    }
  })
  return reviews.sort(byProjectPriority)
}
