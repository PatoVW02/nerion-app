import type { DownloadFinding } from '../../shared/downloads'
import type { CleanupPreview, CleanupPreviewItem } from '../../shared/contracts'
import { storageGuide } from '../../shared/storage-guide'
import type { AppLeftover, DiskEntry, SuspiciousFinding } from '../types'
import type { CacheReview } from './cache-groups'
import type { ProjectReview } from './project-dependencies'
import { normalizeUiPath, pathBasename, pathParent } from './path'
import { bySize } from './cleanup-order'
import { selectedParent } from './deletion-selection'

export type Source = 'smart' | 'files' | 'background' | 'overview'
export type ReviewHint = { displayName?: string; title: string; why: string; detail?: string; caution?: boolean }
export type ReviewRequest = { startUnchecked?: boolean; entries: DiskEntry[]; hints?: Map<string, ReviewHint>; source: Source; checks?: DownloadFinding[] }
export type ReviewRow = ReviewHint & CleanupPreviewItem & { entry: DiskEntry; bytes: number; fallback: boolean }

function location(path: string, home: string | null) {
  const key = normalizeUiPath(path).toLowerCase()
  const base = home ? normalizeUiPath(home).toLowerCase() : ''
  if (base && pathParent(key) === base + '/downloads') return 'Downloads'
  if ((base && (key === base + '/.trash' || key.startsWith(base + '/.trash/'))) ||
      /^[a-z]:\/\$recycle\.bin(?:\/|$)/.test(key)) return 'Already in Trash'
  if (key.endsWith('/logs') || key.includes('/logs/')) return 'Logs'
  if (/\/(?:\.?cache|caches|deriveddata)(?:\/|$)/.test(key)) return 'Cached files'
  if (key.includes('/tmp/') || key.includes('/temp/')) return 'Temporary files'
  return 'Standard cleanup'
}

// Review expands a leftover into all its files. Only offer the group if
// every file can go to Review, including files outside the primary location.
export function selectableLeftovers(groups: AppLeftover[], overlapsReview: (path: string) => boolean, removed: ReadonlySet<string>) {
  const available = (path: string) => !removed.has(path) && !overlapsReview(path)
  return groups.filter(group => group.confidence === 'recommended' && group.artifacts.length > 0 &&
    available(group.path) && group.artifacts.every(file => available(file.path))).sort(bySize)
}

export function standardSummary(entries: DiskEntry[], home: string | null) {
  const kinds = new Set(entries.map(entry => location(entry.path, home)))
  const labels = [
    ...(kinds.has('Cached files') ? ['caches'] : []),
    ...(kinds.has('Temporary files') ? ['temporary files'] : []),
    ...(kinds.has('Logs') ? ['logs'] : []),
    ...(kinds.has('Already in Trash') ? ['Trash'] : []),
  ]
  if (!labels.length) return entries.length.toLocaleString() + (entries.length === 1 ? ' item' : ' items')
  const list = new Intl.ListFormat('en', { style: 'short' }).format(labels)
  return list[0].toUpperCase() + list.slice(1)
}

export function downloadHint(file: DownloadFinding): ReviewHint {
  const age = file.ageDays.toLocaleString() + ' days'
  if (file.kind === 'duplicate') return {
    title: 'Exact duplicates', why: 'The two files have the same contents. Keeping ' + pathBasename(file.keeper) + '.',
    detail: 'The contents match. Keep both if their names, locations or other details matter. You’re keeping ' + file.keeper,
    caution: true,
  }
  if (file.kind === 'partial') return {
    title: 'Unfinished downloads', why: 'This download may be unfinished. Check if you can resume it.',
    detail: 'No change for ' + age + '. The name suggests this download stopped early. Check your browser before removing it.',
    caution: true,
  }
  if (file.kind === 'image') return {
    title: 'Installer disk images', why: 'You chose an older disk image with an installer or app name.',
    detail: 'No change for ' + age + '. Check that it only contains an installer and that you can download it again.',
    caution: true,
  }
  return {
    title: 'Older installers', why: 'You chose an older installer. Keep any version you might need again.',
    detail: 'The file format and name suggest an installer. No change for ' + age + '. Nerion can’t tell if you installed the app.',
    caution: true,
  }
}

export function smartReview(entries: DiskEntry[], automatic: ReadonlySet<string>, home: string | null,
  projects: ProjectReview[], caches: CacheReview[], leftovers: AppLeftover[],
  findings: SuspiciousFinding[], downloads: DownloadFinding[] = []): ReviewRequest {
  const hints = new Map<string, ReviewHint>()
  for (const entry of entries) {
    const title = location(entry.path, home)
    const why = title === 'Downloads' || !automatic.has(entry.path) ? 'You selected this in Smart Clean.'
      : title === 'Already in Trash' ? 'Smart Clean selected these because they’re already in Trash.'
      : title === 'Logs' ? 'These logs record app activity and errors. Keep them if you’re fixing a problem.'
      : title === 'Cached files' ? 'These files help apps load faster. Apps may need to make them again.'
      : title === 'Temporary files' ? 'Smart Clean included files from a temporary folder.'
      : 'Smart Clean found these files in a folder that usually holds temporary files.'
    hints.set(entry.path, { title, why, caution: title === 'Downloads',
      detail: title === 'Downloads' ? 'Keep any originals you need. Older downloads may still be useful.' : undefined })
  }
  for (const project of projects) for (const item of project.items) {
    if (!hints.has(item.entry.path)) continue
    const auto = automatic.has(item.entry.path)
    hints.set(item.entry.path, {
      title: project.name + ' · project packages',
      why: auto ? 'Your settings include files Python can make again in projects that haven’t changed recently.'
        : project.status === 'recent' ? 'You selected folders in a recently active project.'
        : item.kind === 'locked' ? 'You’ll need to reinstall these packages to use the project again.'
        : item.kind === 'bytecode' ? 'You selected caches Python can rebuild.'
        : 'You selected these folders. Check that you can restore them.',
      detail: item.reason, caution: item.kind !== 'bytecode',
    })
  }
  for (const group of caches) for (const item of group.items) {
    if (!hints.has(item.entry.path)) continue
    const { advice } = item
    hints.set(item.entry.path, {
      title: group.name + ' · cache',
      why: advice.tone === 'keep' ? 'You selected this cache. Nerion recommends keeping it.'
        : advice.tone === 'check' ? 'You selected this cache. Check it before removing it.'
        : 'You selected a suggested cache.',
      detail: advice.detail,
      caution: advice.tone !== 'suggested' || item.guide.kind !== 'build',
    })
  }
  for (const group of leftovers) for (const file of group.artifacts) {
    if (hints.has(file.path)) hints.set(file.path, {
      title: group.name + ' · leftovers', why: 'You selected data linked to a removed app.',
      detail: group.evidence?.join(' · ') || group.location, caution: true,
    })
  }
  for (const finding of findings) if (hints.has(finding.path)) hints.set(finding.path, {
    title: 'Security review', why: 'You picked this item for removal. It could be harmless.',
    detail: finding.summary, caution: true,
  })
  const checks = downloads.filter(file => hints.has(file.path))
  for (const file of checks) hints.set(file.path, downloadHint(file))
  return { entries, hints, source: 'smart', checks }
}

export function reviewGroups(request: ReviewRequest, preview: CleanupPreview, home: string | null) {
  const metadata = new Map(preview.items.map(item => [item.path, item]))
  const groups = new Map<string, ReviewRow[]>()
  const seen = new Set<string>()
  for (const entry of request.entries) {
    const key = normalizeUiPath(entry.path)
    if (seen.has(key)) continue
    seen.add(key)
    const current = metadata.get(entry.path)
    if (!current) throw new Error('Nerion couldn’t check this item.')
    const check: CleanupPreviewItem = !current.link && current.directory !== undefined && current.directory !== entry.isDir
      ? { ...current, disposition: 'unavailable', problem: 'The file type changed. Scan again.' } : current
    const fallback = check.allocatedBytes === undefined && !check.problem
    const bytes = check.problem || check.link ? 0 : check.allocatedBytes ??
      (entry.hardlinkDuplicate ? 0 : entry.allocatedBytes ?? entry.sizeKB * 1024)
    const guide = storageGuide(entry.path, entry.isDir, home)
    const hint = request.hints?.get(entry.path)
    const title = check.problem ? 'Unavailable' : check.alreadyInTrash ? 'Already in Trash'
      : check.contentsOnly ? entry.name + ' · contents only'
      : hint?.title ?? (request.source === 'background' ? location(entry.path, home) : 'File selection')
    const why = check.problem ? 'These items will be skipped.'
      : hint?.why ?? (request.source === 'background' ? 'A background scan found these files for you to review.'
        : 'You selected these in the file browser.')
    const row: ReviewRow = { ...check, title, why, entry, bytes, fallback, displayName: hint?.displayName,
      detail: hint?.detail ?? guide?.impact, caution: hint?.caution || guide?.kind === 'keep' || check.contentsOnly }
    const id = JSON.stringify([title, why, row.disposition])
    const bucket = groups.get(id) ?? []
    bucket.push(row)
    groups.set(id, bucket)
  }
  const order = { permanent: 0, trash: 1, unavailable: 2 }
  return Array.from(groups, ([id, rows]) => ({
    id, rows: rows.sort((a, b) => b.bytes - a.bytes), title: rows[0].title, why: rows[0].why,
    disposition: rows[0].disposition, caution: rows.some(row => row.caution),
    bytes: rows.reduce((sum, row) => sum + row.bytes, 0),
  })).sort((a, b) => order[a.disposition] - order[b.disposition] ||
    Number(b.caution) - Number(a.caution) || b.bytes - a.bytes)
}

export function reviewTotals(rows: ReviewRow[], selected: ReadonlySet<string>) {
  const included = new Set(rows.filter(row => !row.problem && selected.has(row.path))
    .map(row => normalizeUiPath(row.path)))
  const covered = new Set<string>()
  const targets: ReviewRow[] = []
  let now = 0, later = 0, permanent = 0
  for (const row of rows) {
    if (row.disposition === 'unavailable') continue
    if (selectedParent(row.path, included)) { covered.add(row.path); continue }
    if (!selected.has(row.path)) continue
    targets.push(row)
    if (row.disposition === 'permanent') { now += row.bytes; permanent++ }
    else later += row.bytes
  }
  // A block with links in several selected folders is only reclaimable once
  // every link is gone. Credit the last action, including Trash when mixed.
  const shared = new Map<number, { seen: number; count: number; bytes: number; owner: ReviewRow }>()
  const amounts = new Map<string, number>()
  for (const row of targets) {
    amounts.set(row.path, row.bytes)
    for (const link of row.shared ?? []) {
      const previous = shared.get(link.id)
      if (!previous) shared.set(link.id, { ...link, owner: row })
      else {
        previous.seen += link.seen
        previous.count = Math.max(previous.count, link.count)
        if (row.disposition === 'trash') previous.owner = row
      }
    }
  }
  for (const { seen, count, bytes, owner } of shared.values()) {
    if (seen !== count) continue
    amounts.set(owner.path, amounts.get(owner.path)! + bytes)
    if (owner.disposition === 'permanent') now += bytes
    else later += bytes
  }
  return { targets, covered, now, later, permanent, trash: targets.length - permanent, amounts }
}
