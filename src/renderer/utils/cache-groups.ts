import { byAmount, byEntrySize, byPriority, bySize, type CleanupPriority } from './cleanup-order'
import type { CacheActivity, CacheActivityRequest, CacheApp } from '../../shared/cache-activity'
import type { StorageSuggestion } from '../../shared/cleanup-candidates'
import { activeMatches, type SharedReview, type CacheEvidence } from './shared-cache-review'
import { matchesPrebuilt, prebuiltPod, verifiedWebLayout, webCacheOwner } from '../../shared/cache-rules'
import { cautions, isCacheGuide } from '../../shared/storage-guide'
import { normalizeUiPath } from './path'
import type { createProjectIndex } from './project-dependencies'

type Index = ReturnType<typeof createProjectIndex>
type Scope = { kind: 'app'; name: CacheApp } | { kind: 'tool' | 'derived' | 'local'; name: string }
type Source = { item: StorageSuggestion; scope: Scope }
export type CacheType = 'project' | 'app' | 'tool' | 'other'
export type CacheItem = StorageSuggestion & { blocked?: string; checking?: boolean; changed?: number; evidence?: CacheEvidence }
interface Owner {
  id: string
  type: CacheType
  name: string
  root?: string
  problem?: string
  ownerDate?: number | null
  running?: boolean | null
}
export interface CacheGroup extends Owner {
  items: CacheItem[]
  sizeKB: number
  availableKB: number
  cacheDate: number | null
  survey?: Pick<SharedReview, 'checked' | 'coverage'>
}
type CacheAdvice = {
  tone: CleanupPriority
  label: string
  detail: string
}
export type ReviewedCacheItem = CacheItem & {
  advice: CacheAdvice
  active: ReturnType<typeof activeMatches>
}
export interface CacheReview extends CacheGroup {
  priority: CleanupPriority
  items: ReviewedCacheItem[]
  status: 'idle' | 'running' | 'recent' | 'unknown' | 'shared' | 'keep'
  ageDays: number | null
  suggestedKB: number
  olderShared: ReviewedCacheItem[]
  olderSharedKB: number
  olderLinked: ReviewedCacheItem[]
  olderLinkedKB: number
  reviewFirst: ReviewedCacheItem[]
  reviewFirstKB: number
}

const shared: [RegExp, string][] = [
  [/^\.gradle\//, 'Gradle'], [/^\.m2\//, 'Robolectric'], [/^(\.npm|appdata\/local\/npm-cache)\//, 'npm & npx'],
  [/^(library\/caches|\.cache|appdata\/local)\/pip\//, 'pip'], [/^(library\/caches|\.cache)\/pnpm\//, 'pnpm'],
  [/^(library\/caches|\.cache|appdata\/local)\/ms-playwright$/, 'Playwright'],
  [/^library\/caches\/electron\//, 'Electron'],
  [/^library\/caches\/org\.swift\.swiftpm\//, 'Swift Package Manager'],
  [/^library\/caches\/cocoapods\//, 'CocoaPods'], [/^library\/caches\/reactnative(?:\/|$)/, 'React Native'],
  [/^library\/caches\/homebrew\//, 'Homebrew'], [/^library\/caches\/dotslash\//, 'DotSlash'],
  [/^\.cache\/hyperframes\//, 'HyperFrames'], [/^library\/application support\/pyinstaller\//, 'PyInstaller'],
  [/^library\/application support\/google\/googleupdater\//, 'Google Updater'],
]

// Ownership labels apply only to the existing, narrowly matched cache candidates.
// Never turn a parent folder, an app profile or a project into a cleanup target.
function identify(item: StorageSuggestion, home: string): Scope {
  const key = normalizeUiPath(item.entry.path)
  const rel = home && key.startsWith(home + '/') ? key.slice(home.length + 1) : ''
  const bucket = /^Library\/Developer\/Xcode\/DerivedData\/([^/]+)\//.exec(rel)
  if (bucket) return { kind: 'derived', name: bucket[1] }
  const lower = rel.toLowerCase()
  const tool = shared.find(([pattern]) => pattern.test(lower))
  if (tool) return { kind: 'tool', name: tool[1] }
  const folder = /^(?:library\/(?:application support|caches)|appdata\/(?:local|roaming))\/(google\/chrome|code|codex|spark desktop|pgadmin 4)\//.exec(lower)?.[1]
  if (folder) {
    const app: Record<string, CacheApp> = {
      'google/chrome': 'Google Chrome', code: 'Visual Studio Code', codex: 'Codex',
      'spark desktop': 'Spark Desktop', 'pgadmin 4': 'pgAdmin 4',
    }
    return { kind: 'app', name: app[folder] }
  }
  return { kind: 'local', name: item.guide.title }
}

export function cacheSources(items: StorageSuggestion[], home: string | null) {
  const root = normalizeUiPath(home ?? '')
  const sources = items.map(item => ({ item, scope: identify(item, root) }))
  const apps = new Set<CacheApp>()
  const derived = new Set<string>()
  for (const { scope } of sources) {
    if (scope.kind === 'app') apps.add(scope.name)
    if (scope.kind === 'derived') derived.add(scope.name)
  }
  const request: CacheActivityRequest = { apps: [...apps], derived: [...derived] }
  return { sources, request }
}

function ownerFor({ item, scope }: Source, index: Index, activity: CacheActivity | null): Owner {
  const { name } = scope
  if (scope.kind === 'tool') return { id: 'tool:' + name, type: 'tool', name }
  if (scope.kind === 'app') {
    const app = activity?.apps[scope.name]
    return {
      id: 'app:' + name, type: 'app', name, running: app?.running ?? null, ownerDate: app?.lastUsed ?? null,
      problem: !activity ? 'Checking app activity…' : app?.running == null ? 'Nerion couldn’t tell whether the app is open.'
        : !app.lastUsed ? 'macOS didn’t give a reliable last-used date.' : undefined,
    }
  }
  const derived = scope.kind === 'derived'
  const workspace = derived ? activity?.workspaces.find(w => w.folder === name)?.path : undefined
  if (derived && (!workspace || !index.hasDirectory(workspace))) {
    return {
      id: 'derived:' + name, type: 'other', name: 'Xcode · ' + name.replace(/-[a-z]{28}$/, ''),
      root: workspace ?? name,
      problem: !activity ? 'Checking Xcode workspace…' : 'No matching Xcode project found. Include the project folder in your scan.',
    }
  }
  if (!item.caution && item.guide.kind !== 'build') {
    return { id: 'unverified', type: 'other', name: 'Other caches', problem: 'Nerion couldn’t tell which app made these files.' }
  }
  const { project } = index.resolve(workspace ?? item.entry.path)
  if (project.root) return {
    id: 'project:' + project.id, type: 'project', name: project.name, root: project.root,
    ownerDate: project.changed, problem: project.activityProblem,
  }
  return { id: 'other', name: 'Caches with no known owner', type: 'other', problem: 'No matching project found. Scan the project folder to check for recent changes.' }
}

export function groupCaches(
  sources: Source[], index: Index, activity: CacheActivity | null, archiveDates?: ReadonlyMap<string, number>,
  survey?: SharedReview,
): CacheGroup[] {
  const groups = new Map<string, CacheGroup>()
  for (const source of sources) {
    const { item } = source
    const owner = ownerFor(source, index, activity)
    let group = groups.get(owner.id)
    if (!group) {
      group = { ...owner, items: [], sizeKB: 0, availableKB: 0, cacheDate: 0 }
      if (owner.type === 'tool' && survey) group.survey = { checked: survey.checked, coverage: survey.coverage }
      groups.set(group.id, group)
    }
    const { entry } = item
    const partial = index.isPartial(normalizeUiPath(entry.path))
    const changed = entry.isDir ? entry.latestChange : archiveDates?.get(entry.path)
    if (partial || !changed || !Number.isSafeInteger(changed) || changed < 0) group.cacheDate = null
    else if (group.cacheDate !== null) group.cacheDate = Math.max(group.cacheDate, changed)
    const boundary = '/Library/Caches/'
    const offset = entry.path.indexOf(boundary)
    const web = offset >= 0 && webCacheOwner(entry.path.slice(offset + boundary.length))
    const checking = owner.type === 'app' && !activity
    let blocked = item.caution || !isCacheGuide(item.guide) ? item.guide.impact
      : partial ? 'Nerion couldn’t check everything here. Scan again before cleaning.'
      : entry.hardlinkDuplicate ? 'This file is already counted elsewhere.'
      : owner.running ? 'Quit this app and recheck its caches.'
      : checking ? 'Checking app activity…'
      : web && owner.running !== false ? 'Couldn’t verify that the app is closed.'
      : web && !verifiedWebLayout(entry.name, index.children(entry.path)) ? 'Can’t verify these are temporary web files.'
      : undefined
    if (!blocked && owner.name === 'CocoaPods') {
      const folder = entry.path.slice(0, offset + boundary.length)
      const pod = prebuiltPod(entry.path.slice(folder.length))
      if (pod) {
        const spec = folder + pod.spec
        const hasSpec = index.children(spec.slice(0, spec.lastIndexOf('/'))).some(e =>
          e.path === spec && !e.isDir && e.sizeKB > 0 && !e.hardlinkDuplicate)
        if (!hasSpec || index.isPartial(spec) || !matchesPrebuilt(pod, index.children(entry.path))) {
          blocked = 'Nerion couldn’t check the package details or files. Keep this copy.'
        }
      }
    }
    const evidence = !blocked && owner.type === 'tool' ? survey?.forItem(owner.name, entry) : undefined
    if (evidence?.blocked) blocked = evidence.blocked
    group.items.push({ ...item, blocked, checking, changed, evidence })
    group.sizeKB += entry.sizeKB
    if (!blocked) group.availableKB += entry.sizeKB
  }
  return [...groups.values()]
}

// A cache can be replaceable and still worth keeping. Give the recommendation
// first, then explain the cost of removing it without changing eligibility.
function cacheAdvice(item: CacheItem, group: CacheGroup, status: CacheReview['status'], count: number, days: number): CacheAdvice {
  const { blocked, caution, evidence, guide } = item
  if (caution) return { tone: 'keep', label: 'Keep', detail: 'Contains ' + cautions[caution] + '. Smart Clean skips this folder.' }
  if (blocked) return { tone: 'keep', label: 'Keep', detail: blocked }
  const impact = evidence?.fragment ? 'This Gradle download didn’t finish. You may need to start it again.'
    : guide.kind === 'build' ? 'Rebuilding this cache may slow down your next build.'
    : guide.kind === 'download' ? 'Keep a copy for offline use. Downloading again may require signing in.'
    : guide.impact
  if (count) {
    const projects = count === 1 ? '1 recently changed project' : count.toLocaleString() + ' recently changed projects'
    const link = evidence?.kind === 'pinned'
      ? (count === 1 ? ' lists ' : ' list ') + (evidence.versionName ?? 'this version') + '.'
      : ' may need these files.'
    return { tone: 'keep', label: 'Keep for active projects', detail: projects + link + ' ' + impact }
  }
  if (status === 'recent' || status === 'idle') {
    const recent = status === 'recent'
    const activity = recent ? 'There was activity in the last ' + days + ' days.' : 'No activity found for at least ' + days + ' days.'
    return { tone: recent ? 'keep' : 'suggested', label: recent ? 'Keep for now' : 'Suggested',
      detail: activity + (guide.kind === 'build' ? ' Let builds finish first. ' : ' ') + impact }
  }
  if (group.survey?.coverage === 'pending') {
    return { tone: 'check', label: 'Checking projects…', detail: 'Wait for Nerion to check which projects might need this cache.' }
  }
  if (status === 'unknown' && group.problem) return { tone: 'check', label: 'Check first', detail: group.problem + ' ' + impact }
  const check = evidence?.kind === 'unmatched' ? 'No version match in the projects checked.'
    : evidence?.kind === 'pinned' ? 'A project lists ' + (evidence.versionName ?? 'this version') + '.'
    : evidence?.fragment ? '' : guide.kind === 'build' ? 'Check for running builds first.'
    : guide.kind === 'download' ? 'Other projects may need these files.' : ''
  return { tone: 'check', label: 'Check first', detail: check ? check + ' ' + impact : impact }
}

export function reviewCaches(groups: CacheGroup[], days: number, now = Date.now()): CacheReview[] {
  const result = groups.map((g): CacheReview => {
    const newest = Math.max(g.ownerDate ?? 0, g.cacheDate ?? 0)
    const seconds = Math.floor(now / 1000) - newest
    const known = !g.problem && !!g.cacheDate && (g.type === 'tool' || !!g.ownerDate) && seconds >= 0
    const ageDays = known ? Math.floor(seconds / 86400) : null
    const status = g.running ? 'running' : !g.availableKB ? 'keep' : g.type === 'tool' ? 'shared'
      : ageDays === null || g.type === 'other' ? 'unknown' : ageDays < days ? 'recent' : 'idle'
    const suggestedKB = status === 'idle' ? g.availableKB : 0
    // Look for active projects at every cache age. Only the older breakdown
    // depends on the last write. A project can read a cache without changing it.
    const items = g.items.map(item => {
      const active = !item.blocked && !item.caution && item.evidence ? activeMatches(item.evidence, days, now) : []
      return { ...item, active, advice: cacheAdvice(item, g, status, active.length, days) }
    }).sort((a, b) => byPriority(a.advice.tone, b.advice.tone) || byEntrySize(a, b))
    const olderShared = status === 'shared' ? items.filter(item =>
      !item.blocked && item.changed && item.changed > 0 && item.changed <= now / 1000 - days * 86400) : []
    const size = (rows: CacheItem[]) => rows.reduce((sum, i) => sum + i.entry.sizeKB, 0)
    const olderLinked = olderShared.filter(i => i.active.length > 0)
    const reviewFirst = olderShared.filter(i => !i.active.length && i.evidence?.kind === 'unmatched' && i.guide.kind === 'download')
    return {
      ...g, items, status, ageDays, suggestedKB, olderShared, olderSharedKB: size(olderShared),
      priority: items[0]?.advice.tone ?? 'keep',
      olderLinked, olderLinkedKB: size(olderLinked), reviewFirst, reviewFirstKB: size(reviewFirst),
    }
  })
  return result.sort((a, b) => byPriority(a.priority, b.priority) || bySize(a, b))
}

// Keep the complete activity history and advice for Info. Removing a blocked
// item before reviewing the group could make its other caches look inactive.
export function selectableCacheGroups(reviews: CacheReview[]): CacheReview[] {
  // All cache candidates are nonempty. Reuse an already filtered list when searching.
  if (reviews.every(group => group.availableKB === group.sizeKB)) return reviews
  return reviews.flatMap(group => {
    const items = group.items.filter(item => !item.blocked)
    if (!items.length) return []
    if (items.length === group.items.length) return [group]
    // The suggested and shared breakdowns already exclude blocked items.
    return [{ ...group, items, sizeKB: group.availableKB, priority: items[0].advice.tone }]
  }).sort((a, b) => byPriority(a.priority, b.priority) || bySize(a, b))
}

// Use the same set for matching, measuring and drawing each row. Keep the full
// review alongside it so an item's safety checks survive a change of filter.
export function visibleCacheGroups(reviews: CacheReview[], filter: string, query: string, selected: ReadonlySet<string>) {
  const term = query.trim().toLowerCase()
  return selectableCacheGroups(reviews).flatMap(group => {
    let items: ReviewedCacheItem[]
    switch (filter) {
      case 'selected': items = group.items.filter(i => !i.blocked && selected.has(i.entry.path)); break
      case 'first': items = group.reviewFirst; break
      case 'linked': items = group.items.filter(i => i.active.length); break
      case 'olderLinked': items = group.olderLinked; break
      case 'older': items = group.olderShared; break
      case 'uncertain': {
        const classified = new Set([...group.reviewFirst, ...group.olderLinked])
        items = group.olderShared.filter(i => !classified.has(i))
        break
      }
      default:
        if (filter !== 'all' && filter !== group.type && filter !== group.status) return []
        items = group.items
    }
    if (!items.length) return []
    if (term && !group.name.toLowerCase().includes(term) && !group.root?.toLowerCase().includes(term) &&
        !items.some(({ entry, guide, evidence }) => entry.path.toLowerCase().includes(term) ||
          guide.title.toLowerCase().includes(term) || evidence?.source?.toLowerCase().includes(term) ||
          evidence?.reason.toLowerCase().includes(term) || evidence?.matches.some(m => m.file.toLowerCase().includes(term)))) return []
    const amount = items === group.items ? group.sizeKB : items.reduce((sum, i) => sum + i.entry.sizeKB, 0)
    const linkedKB = items.reduce((sum, i) => sum + (i.active.length ? i.entry.sizeKB : 0), 0)
    const keepKB = items.reduce((sum, i) => sum + (i.advice.tone === 'keep' ? i.entry.sizeKB : 0), 0)
    return [{ group, items, amount, linkedKB, keepKB, priority: items[0].advice.tone }]
  }).sort(byAmount)
}
