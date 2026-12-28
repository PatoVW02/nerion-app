import { isElectronArchive, prebuiltPod, verifiedWebLayout, webCacheOwner } from '../../shared/cache-rules'
import { cautions, type Caution } from '../../shared/storage-guide'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import type { CacheGroup, CacheItem } from './cache-groups'
import type { ReviewRequest } from './cleanup-review'
import { formatSize } from './format'
import { normalizeUiPath } from './path'
import { activeMatches } from './shared-cache-review'
import { DEFAULT_IDLE_DAYS } from './project-dependencies'

export type Bucket = 'quick' | 'check' | 'keep'
type Decision = { bucket: Bucket; name: string; reason: string; running?: boolean }
export type CacheLine = Decision & { sizeKB: number; entries: DiskEntry[]; examples: string[] }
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
  groups: CacheGroup[]
  isPartial: (key: string) => boolean
  cautionFor: (key: string) => Caution | undefined
  findings: { path: string }[]
  unchecked: ReadonlySet<string>
}

const keep = (name: string, reason: string): Decision => ({ name, reason, bucket: 'keep' })
const check = (name: string, reason: string): Decision => ({ name, reason, bucket: 'check' })
const incomplete = keep('Incomplete scan', 'Nerion couldn’t check every file here. Scan this folder again.')
const flagged = keep('Security review', 'Check the flagged items in Smart Clean before removing anything here.')

function assess(group: CacheGroup, item: CacheItem, relative: string, tree: Options['tree']): Decision {
  const { entry, blocked, evidence } = item
  const app = webCacheOwner(relative)
  if (item.caution) return keep(group.name, 'Contains ' + cautions[item.caution] + '. Keep these files.')
  if (app && !verifiedWebLayout(entry.name, tree.get(entry.path) ?? [])) {
    return keep(app, 'Nerion couldn’t confirm these are temporary web files.')
  }
  if (app && group.running) return {
    ...keep(app, 'Running now. Quit ' + app + ' and recheck to review its web caches.'), running: true,
  }
  if (blocked) return keep(group.name, blocked)
  if (app) {
    if (group.running !== false) return keep(app, 'Nerion couldn’t tell if the app was closed.')
    return check(app, 'App closed. These web files can reload. Keep them for offline use.')
  }
  if (group.type !== 'tool') return keep(group.name, 'Open Smart Clean to see when you last used these files and what removing them could change.')
  if (group.survey?.coverage === 'pending') return keep(group.name, 'Checking which projects use these files…')
  if (evidence && activeMatches(evidence, DEFAULT_IDLE_DAYS, Date.now()).length) {
    return keep(group.name, 'A recent project may need these files. Check the projects in Smart Clean.')
  }
  if (evidence?.kind === 'pinned') return keep(group.name, 'A project lists this version. Keep it if you build offline.')
  if (group.name === 'Swift Package Manager') {
    const largest = (tree.get(entry.path) ?? []).reduce<DiskEntry | undefined>((a, b) =>
      b.isDir && (!a || b.sizeKB > a.sizeKB) ? b : a, undefined)
    const biggest = largest ? ' Largest is ' + largest.name.replace(/-[a-f0-9]{8}$/, '') + ' (' + formatSize(largest.sizeKB) + ').' : ''
    return keep('Swift packages', 'Your projects may still need these packages. Nerion can’t tell if you can download them again.' + biggest)
  }
  if (group.name === 'DotSlash') return keep('DotSlash', 'May contain installed developer tools or an unfinished download.')
  if (prebuiltPod(relative)) {
    return check('CocoaPods · React Native', 'Downloaded build packages. Finish builds first and keep copies you need offline.')
  }
  if (group.name === 'React Native' && !entry.isDir &&
      /^ReactNative\/(reactnative-(core|dependencies)|hermes-ios)-\d+(\.\d+){1,3}-(debug|release)\.tar\.gz$/.test(relative)) {
    return check('React Native downloads', 'Downloaded build files. Keep versions you need offline or can’t get again.')
  }
  if (group.name === 'pnpm' && /^pnpm\/v\d+\/metadata(-full)?$/.test(relative)) {
    return check('pnpm package listings', 'A list of available packages. pnpm may need to download the list again.')
  }
  if (isElectronArchive(relative)) return check('Electron downloads', 'A download used to run apps. Finish your builds and check that you can download this version again.')
  return keep(group.name, 'Shared tool files can affect several projects. Check them in Smart Clean.')
}

function remainder(name: string, caution?: Caution): Decision {
  if (name === 'com.readdle.SparkDesktop') return keep('Spark updates and data', 'An app update or local database may still be needed. Let Spark manage these files.')
  if (name === 'Spark Desktop' || name === 'com.readdle.SparkDesktop.helper') {
    return keep('Spark app data', 'May include messages and AI models. Quick cleanup skips this folder.')
  }
  if (name === 'PassKit') return keep('Wallet data', 'Let macOS manage this data.')
  if (caution) return keep(caution === 'symbols' ? 'Release files and symbols' :
    caution === 'database' ? 'Folders with databases' : 'Protected files',
  'The remaining contents include ' + cautions[caution] + '. A full folder cleanup could remove data you need.')
  if (name === 'Codex' || name === 'Google') return keep('Other app data', 'Nerion keeps your profiles and other files it can’t confirm are temporary.')
  return keep('Other files', 'Nerion couldn’t tell if these files are temporary or if you can get them back.')
}

// Reconcile against the same immediate children as the storage map. Never
// sum a parent and its children. Unclassified bytes stay with the parent.
export function cacheCoverage({ home, tree, summary, quick, groups, isPartial, cautionFor, findings, unchecked }: Options): CacheCoverage | null {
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
  const byRoot = new Map<string, { group: CacheGroup; item: CacheItem; relative: string }[]>()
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
    const key = JSON.stringify([decision.bucket, decision.name, decision.reason])
    const line = result.get(key) ?? { ...decision, sizeKB: 0, entries: [], examples: [] }
    totals[decision.bucket] += kb
    if (decision.running) running += kb
    line.sizeKB += kb
    if (decision.bucket !== 'keep') line.entries.push(entry)
    line.examples.push(entry.path.slice(root.length + 1))
    result.set(key, line)
  }
  for (const parent of roots) {
    if (parent.sizeKB <= 0) continue
    total += parent.sizeKB
    if (warnings.has(parent.name)) { add(flagged, parent); continue }
    if (parent.hardlinkDuplicate) { add(incomplete, parent); continue }
    if (quickKeys.has(parent.path)) {
      if (isPartial(parent.path) || byRoot.has(parent.name)) { add(incomplete, parent); continue }
      add({ bucket: 'quick', name: 'App caches', reason: 'Apps may need to make these files again or download them.' }, parent)
      continue
    }
    if (unchecked.has(parent.path)) {
      add(keep('Items you left out', 'You unchecked these items in Smart Clean.'), parent)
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
      const decision = isPartial(item.entry.path) ? incomplete : assess(group, item, relative, tree)
      if (decision.bucket === 'check' && group.type === 'tool' && group.survey?.coverage !== 'checked') {
        limitedProjects = true
      }
      add(decision, item.entry)
    }
    if (outside) add(isPartial(parent.path) ? incomplete : remainder(parent.name, cautionFor(parent.path)), parent, outside)
  }
  return total ? { total, totals, running, limitedProjects, partial: isPartial(root),
    lines: [...result.values()].sort((a, b) => b.sizeKB - a.sizeKB) } : null
}

export function separateReview(line: CacheLine): ReviewRequest | null {
  if (line.bucket !== 'check' || !line.entries.length) return null
  return {
    source: 'overview', startUnchecked: true, entries: line.entries,
    hints: new Map(line.entries.map(e => [e.path, {
      title: line.name, why: line.reason, caution: true,
      displayName: prebuiltPod(e.path.split('/Library/Caches/')[1] ?? '')?.name,
    }])),
  }
}
