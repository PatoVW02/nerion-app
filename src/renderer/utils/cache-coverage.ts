import { isElectronArchive, prebuiltPod, webCacheOwner } from '../../shared/cache-rules'
import { cautions, type Caution } from '../../shared/storage-guide'
import type { ProtectionFor } from '../../shared/protection'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import type { CacheReview, ReviewedCacheItem } from './cache-groups'
import type { ReviewHint, ReviewRequest } from './cleanup-review'
import { normalizeUiPath, pathParent } from './path'
import { bySize } from './cleanup-order'

export type Bucket = 'quick' | 'check' | 'keep'
type Decision = { bucket: Bucket; name: string; reason: string; running?: boolean; locked?: boolean }
export type CacheLine = Decision & { sizeKB: number; entries: DiskEntry[]; unavailable: { path: string; sizeKB: number }[] }
export type CacheCoverage = {
  total: number
  totals: Record<Bucket, number>
  lines: CacheLine[]
  partial: boolean
  limitedProjects: boolean
  running: number
}

type Options = {
  home: string | null
  tree: ReadonlyMap<string, readonly DiskEntry[]>
  summary: ScanSummaryV1 | null
  quick: DiskEntry[]
  groups: CacheReview[]
  isPartial: (key: string) => boolean
  cautionFor: (key: string) => Caution | undefined
  findings: { path: string }[]
  protectionFor?: ProtectionFor
}

const keep = (name: string, reason: string): Decision => ({ name, reason, bucket: 'keep' })
const locked = (name: string, reason: string): Decision => ({ ...keep(name, reason), locked: true })
const check = (name: string, reason: string): Decision => ({ name, reason, bucket: 'check' })
const incomplete = locked('Couldn’t verify', 'Scan again to check these files.')
const flagged = locked('Security review', 'Check flagged files separately in Smart Clean.')

// Recommendations are independent of the current checkboxes. For recognized
// caches use the same running-app checks, project matches and age as Smart Clean.
function assess(group: CacheReview, item: ReviewedCacheItem, relative: string): Decision {
  const { entry, blocked, evidence } = item
  const name = group.name
  if (item.caution) return locked(name, 'Contains ' + cautions[item.caution] + '.')
  if (group.running) return { ...locked(name, 'App open. Quit it and recheck.'), running: true }
  if (blocked) return locked(name, blocked)
  if (group.survey?.coverage === 'pending') return locked(name, 'Checking projects…')
  if (item.active.length) return keep(name, 'Recently active projects may need these files.')
  if (evidence?.kind === 'pinned') return keep(name, 'A project uses this version. Keep it for offline builds.')
  if (group.status === 'recent') return keep(name, 'Recently used. Removing it may slow the next launch.')
  if (webCacheOwner(relative)) return check(name, 'App closed. Offline pages may need to reload.')
  if (name === 'Swift Package Manager') return keep(name, 'You may need these packages to build offline.')
  if (name === 'DotSlash') return keep(name, 'May include installed tools or unfinished downloads.')
  if (prebuiltPod(relative)) return check('CocoaPods · React Native', 'Finish builds first. Keep copies you need offline.')
  if (name === 'React Native' && !entry.isDir) return check('React Native downloads', 'Keep versions you can’t download again.')
  if (name === 'pnpm' && /^pnpm\/v\d+\/metadata(-full)?$/.test(relative)) {
    return check('pnpm package lists', 'pnpm may need to download the list again.')
  }
  if (isElectronArchive(relative)) return check('Electron downloads', 'Finish builds first. You may need another download.')
  if (group.status === 'idle') return check(name, 'No recent use. Check for offline files first.')
  return check(name, group.type === 'tool' ? 'Other projects may use these files.' : 'Check that you can rebuild or download these files.')
}

function remainder(name: string, caution?: Caution): Decision {
  if (name === 'com.readdle.SparkDesktop') return locked('Spark updates and data', 'May contain an app update or database.')
  if (name === 'Spark Desktop' || name === 'com.readdle.SparkDesktop.helper') {
    return locked('Spark app data', 'May include messages and offline files.')
  }
  if (name === 'PassKit') return locked('Wallet data', 'Managed by macOS.')
  if (caution) return locked(caution === 'symbols' ? 'Release files and symbols' :
    caution === 'database' ? 'Folders with databases' : 'Protected files', 'Contains ' + cautions[caution] + '.')
  if (name === 'Codex' || name === 'Google') return locked('Other app data', 'May contain profiles and personal settings.')
  return locked('Other files', 'Nerion couldn’t confirm these are temporary.')
}

// Reconcile against the same immediate children as the storage map. Never
// sum a parent and its children. Unclassified bytes stay with the parent.
export function cacheCoverage({ home, tree, summary, quick, groups, isPartial, cautionFor, findings, protectionFor }: Options): CacheCoverage | null {
  if (!home || !summary || summary.cancelled || summary.fatalError) return null
  const root = normalizeUiPath(home) + '/Library/Caches'
  const roots = tree.get(root)
  if (!roots?.length) return null
  const quickKeys = new Set(quick.map(e => e.path))
  const warnings = new Set<string>()
  for (const finding of findings) {
    const key = normalizeUiPath(finding.path)
    if (key.startsWith(root + '/')) warnings.add(key.slice(root.length + 1).split('/')[0])
  }
  const byRoot = new Map<string, { group: CacheReview; item: ReviewedCacheItem; relative: string }[]>()
  for (const group of groups) for (const item of group.items) {
    if (!item.entry.path.startsWith(root + '/') || !item.entry.sizeKB || item.entry.hardlinkDuplicate) continue
    const relative = item.entry.path.slice(root.length + 1)
    const owner = relative.split('/')[0]
    const list = byRoot.get(owner) ?? []
    list.push({ group, item, relative })
    byRoot.set(owner, list)
  }
  const totals = { quick: 0, check: 0, keep: 0 }
  const result = new Map<string, CacheLine>()
  let total = 0, running = 0, limitedProjects = false
  function add(decision: Decision, entry: DiskEntry, kb = entry.sizeKB) {
    if (kb <= 0) return
    const key = JSON.stringify([decision.bucket, decision.name, decision.reason, decision.locked])
    const line = result.get(key) ?? { ...decision, sizeKB: 0, entries: [], unavailable: [] }
    totals[decision.bucket] += kb
    if (decision.running) running += kb
    line.sizeKB += kb
    // A remainder is a measured part of the parent, never permission to remove it.
    if (!decision.locked && kb === entry.sizeKB) line.entries.push(entry)
    else line.unavailable.push({ path: entry.path, sizeKB: kb })
    result.set(key, line)
  }
  for (const parent of roots) {
    if (parent.sizeKB <= 0) continue
    total += parent.sizeKB
    if (warnings.has(parent.name)) { add(flagged, parent); continue }
    if (parent.hardlinkDuplicate) { add(incomplete, parent); continue }
    const protection = protectionFor?.(parent.path)
    const partial = isPartial(parent.path)
    const remaining = protection && protection.kind !== 'partial'
      ? locked(protection.title, 'Nerion can’t remove protected files.')
      : partial || protection ? incomplete : remainder(parent.name, cautionFor(parent.path))
    if (quickKeys.has(parent.path)) {
      if (protection) { add(remaining, parent); continue }
      if (partial || byRoot.has(parent.name) || cautionFor(parent.path)) { add(incomplete, parent); continue }
      add({ bucket: 'quick', name: 'App caches', reason: 'Apps can usually make these files again.' }, parent)
      continue
    }
    const candidates = byRoot.get(parent.name) ?? []
    const paths = new Set(candidates.map(c => c.relative))
    // Stale or overlapping measurements must never become a review action.
    const overlap = paths.size !== candidates.length || candidates.some(({ relative }) => {
      for (let i = relative.lastIndexOf('/'); i >= 0; i = relative.lastIndexOf('/', i - 1)) {
        if (paths.has(relative.slice(0, i))) return true
      }
      return false
    })
    const outside = parent.sizeKB - candidates.reduce((sum, c) => sum + c.item.entry.sizeKB, 0)
    if (overlap || outside < 0) { add(incomplete, parent); continue }
    for (const { group, item, relative } of candidates) {
      const decision = isPartial(item.entry.path) || protectionFor?.(item.entry.path) ? incomplete : assess(group, item, relative)
      if (decision.bucket === 'check' && group.type === 'tool' && group.survey?.coverage !== 'checked') {
        limitedProjects = true
      }
      add(decision, item.entry)
    }
    if (outside) add(remaining, parent, outside)
  }
  for (const line of result.values()) {
    line.entries.sort(bySize)
    line.unavailable.sort(bySize)
  }
  return total ? { total, totals, running, limitedProjects, partial: isPartial(root),
    lines: [...result.values()].sort((a, b) => b.sizeKB - a.sizeKB) } : null
}

export type CacheSelection = {
  request: ReviewRequest
  sizeKB: number
  partial: Set<string>
}

// Intersect with the current, verified targets on every change. Child selections
// from Standard cleanup must never promote a whole folder into Review.
export function cacheSelection(coverage: CacheCoverage, selected: ReadonlySet<string>,
  children: ReadonlyMap<string, DiskEntry[]>): CacheSelection {
  const hints = new Map<string, ReviewHint>()
  const entries: DiskEntry[] = []
  const partial = new Set<string>()
  let sizeKB = 0
  for (const line of coverage.lines) {
    if (line.locked) continue
    for (const parent of line.entries) {
      const whole = selected.has(parent.path)
      const targets = whole ? [parent] : line.bucket === 'quick'
        ? children.get(parent.path)?.filter(child => selected.has(child.path)) ?? [] : []
      if (!whole && targets.length) partial.add(parent.path)
      for (const entry of targets) {
        if (hints.has(entry.path)) continue
        entries.push(entry)
        sizeKB += entry.sizeKB
        hints.set(entry.path, {
          title: line.name, why: line.bucket === 'keep' ? 'You selected this cache. Nerion recommends keeping it.'
            : line.bucket === 'check' ? 'You chose this cache for review.' : line.reason,
          detail: line.bucket === 'quick' ? 'Apps may run more slowly while rebuilding their caches.' : line.reason,
          caution: line.bucket !== 'quick',
          displayName: prebuiltPod(entry.path.split('/Library/Caches/')[1] ?? '')?.name,
        })
      }
    }
  }
  return { request: { source: 'overview', entries: entries.sort(bySize), hints }, sizeKB, partial }
}

export function cacheChildren(entries: DiskEntry[]) {
  const children = new Map<string, DiskEntry[]>()
  for (const entry of entries) {
    const parent = pathParent(entry.path)
    const list = children.get(parent) ?? []
    list.push(entry)
    children.set(parent, list)
  }
  return children
}

// Only pass targets from the current list. Other Smart Clean categories, files
// selected in the storage map and protected remainders are independent.
export function chooseCaches(previous: ReadonlySet<string>, entries: DiskEntry[], selected: boolean,
  children: ReadonlyMap<string, DiskEntry[]>) {
  const next = new Set(previous)
  for (const entry of entries) {
    if (selected) next.add(entry.path)
    else next.delete(entry.path)
    for (const child of children.get(entry.path) ?? []) next.delete(child.path)
  }
  return next
}
