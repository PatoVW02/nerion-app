import { useMemo, useState } from 'react'
import { ChevronRight, FolderOpen, Info } from 'lucide-react'
import type { DiskEntry } from '../types'
import { displayPath, GroupHeading, GroupTools, link, More, plural, titleFor } from './CleanupGroupControls'
import { bySize } from '../utils/cleanup-order'
import { formatSize } from '../utils/format'
import { type DependencyItem, type ProjectReview } from '../utils/project-dependencies'

interface Props {
  inspectedPath?: string
  projects: ProjectReview[]
  days: number
  onDays: (days: number) => void
  selected: ReadonlySet<string>
  disabled: boolean
  onToggle: (path: string) => void
  onCaches: (entries: DiskEntry[], select: boolean) => void
  onInfo: (entry: DiskEntry) => void
  onReveal: (path: string) => void
}

function ItemList({ items, root, inspectedPath, selected, onToggle, onInfo, disabled, onReveal }: Pick<Props,
  'inspectedPath' | 'selected' | 'onToggle' | 'onInfo' | 'disabled' | 'onReveal'> & { items: DependencyItem[]; root: string | null }) {
  const [limit, setLimit] = useState(6)
  return <div>
    {items.slice(0, limit).map(({ entry, reason, kind }) => {
      const path = entry.path
      const relative = root && path.startsWith(root) ? path.slice(root.length + 1) : displayPath(path)
      return <div className="border-t border-white/[0.06] py-2" key={path} data-inspected={inspectedPath === path}>
        <div className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <input type="checkbox" disabled={disabled} className="mt-0.5 shrink-0 accent-blue-500"
              aria-label={'Select ' + path} checked={selected.has(path)} onChange={() => onToggle(path)} />
            <button type="button" title={path} onClick={() => onInfo(entry)}
              className="min-w-0 break-all text-left text-xs text-zinc-200 hover:text-blue-300">{relative}</button>
          </div>
          <span className="shrink-0 text-[11px] tabular-nums text-zinc-300">{formatSize(entry.sizeKB)}</span>
          <button onClick={() => onInfo(entry)} className="text-zinc-400 hover:text-zinc-100"
            aria-label={'Details for ' + path} title="Folder details"><Info size={14} /></button>
          <button onClick={() => onReveal(path)} className="text-zinc-400 hover:text-zinc-100"
            aria-label={'Reveal ' + path} title="Show in folder"><FolderOpen size={14} /></button>
        </div>
        <p className="group-caption" title={reason}>{kind === 'bytecode' ? 'Python can rebuild this'
          : kind === 'locked' ? 'You’ll need to install these again' : kind === 'managed' ? 'Keep with the tool that installed it' : 'Check contents first'}</p>
      </div>
    })}
    <More remaining={items.length - limit} onClick={() => setLimit(n => n + 8)} />
  </div>
}

function Project({ project: p, open, toggle, ...props }: Props & { project: ProjectReview; open: boolean; toggle: () => void }) {
  const [showManaged, setShowManaged] = useState(false)
  const selectedCount = p.items.reduce((n, item) => n + Number(props.selected.has(item.entry.path)), 0)
  const active = p.status === 'recent'
  const text = p.ageDays === null ? 'Last change unknown'
    : p.ageDays === 0 ? 'Changed today' : 'Changed ' + plural(p.ageDays, 'day') + ' ago'
  const suggested = p.cacheKB + p.reinstallKB
  const note = active ? 'Keep · ' + text.toLowerCase() : p.reinstallKB ? 'Would need reinstalling · ' + text.toLowerCase()
    : suggested ? 'Can be rebuilt · ' + text.toLowerCase() : 'Check first · ' + text.toLowerCase()
  const shown = open ? showManaged ? p.items : p.items.filter(i => i.kind !== 'managed') : []
  const managed = open ? p.items.filter(i => i.kind === 'managed') : []
  const allCaches = p.caches.length > 0 && p.caches.every(e => props.selected.has(e.path))

  return <div className="group-block">
    <GroupHeading title={titleFor(p)} tip={p.root ?? p.name} note={note} open={open} toggle={toggle}
      amount={p.sizeKB} selected={selectedCount} tone={active ? 'keep' : p.reinstallKB ? 'check' : suggested ? 'suggested' : 'plain'} />
    {open && <div className="group-inside">
      <details className="group-evidence">
        <summary>Why this suggestion?</summary>
        {p.root && <p title={p.root}>{displayPath(p.root)}</p>}
        {p.activityProblem ?? <>
          <p>{p.marker} · Last change {p.changed ? new Date(p.changed * 1000).toLocaleDateString() : 'unknown'}</p>
          <p>{active ? 'Recent activity. Keep these folders for now.'
            : !suggested ? 'Nerion couldn’t confirm how to get these files back.'
            : p.reinstallKB ? 'Check for local edits and make sure you can download the packages again.'
            : 'The original Python files are here.'}</p>
        </>}
        {p.cacheKB > 0 && <p>{formatSize(p.cacheKB)} can be rebuilt</p>}
        {p.reinstallKB > 0 && <p>{formatSize(p.reinstallKB)} needs reinstalling</p>}
      </details>
      {p.cacheKB > 0 && !props.disabled && <button className={link + ' mb-2'}
        onClick={() => props.onCaches(p.caches, !allCaches)}>
        {allCaches ? 'Deselect' : 'Select'} {plural(p.caches.length, 'Python cache')} · {formatSize(p.cacheKB)}
      </button>}
      <ItemList {...props} root={p.root} items={shown} />
      {managed.length > 0 && <>
        <button className={link + ' block py-1.5 text-left'} aria-expanded={showManaged}
          onClick={() => setShowManaged(v => !v)}>
          {showManaged ? 'Hide' : 'Check'} {plural(managed.length, 'managed folder')}
        </button>
        <p className="text-[11px] leading-relaxed text-zinc-400">These belong to an installed tool. Nerion leaves them alone.</p>
      </>}
    </div>}
  </div>
}

export function DeveloperProjects(props: Props) {
  const { projects, days, onDays } = props
  const [opened, setOpened] = useState<string>()
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(5)
  const identified = projects.filter(p => !!p.root)
  const idle = identified.filter(p => p.status === 'idle')
  const caches = idle.reduce((sum, p) => sum + p.cacheKB, 0)
  const reinstall = idle.reduce((sum, p) => sum + p.reinstallKB, 0)
  const atThirty = days > 30 && !caches && !reinstall
    ? identified.filter(p => p.ageDays !== null && p.ageDays >= 30 &&
      p.items.some(item => item.kind === 'bytecode' || item.kind === 'locked')).length
    : 0
  const term = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    const matching = projects.filter(p =>
      (filter === 'all' || filter === 'selected' || filter === p.status || (filter === 'suggested' && p.cacheKB + p.reinstallKB > 0)) &&
      (!term || (p.root ?? p.name).toLowerCase().includes(term) || p.items.some(i => i.entry.path.toLowerCase().includes(term))))
    if (filter !== 'selected') return matching
    return matching.flatMap(p => {
      const items = p.items.filter(i => props.selected.has(i.entry.path))
      if (!items.length) return []
      const caches = p.caches.filter(e => props.selected.has(e.path))
      const reinstall = p.reinstall.filter(e => props.selected.has(e.path))
      const sizeKB = items.reduce((sum, i) => sum + i.entry.sizeKB, 0)
      return [{ ...p, items, sizeKB, caches, reinstall,
        cacheKB: caches.reduce((n, e) => n + e.sizeKB, 0),
        reinstallKB: reinstall.reduce((n, e) => n + e.sizeKB, 0) }]
    }).sort(bySize)
  }, [projects, filter, term, props.selected])
  const show = (value: string) => { setFilter(value); setLimit(5); setOpened(undefined) }
  const suggested = caches + reinstall
  return <div className="group-browser">
    <GroupTools visible={new Set(['all', 'selected', ...(suggested ? ['suggested'] : []), ...projects.map(p => p.status)])} name="projects" days={days} onDays={days => { onDays(days); setLimit(5) }}
      options={{ all: 'All', suggested: 'Suggested', selected: 'Selected', idle: 'Unchanged', recent: 'Recent', unknown: 'Unknown' }}
      filter={filter} show={show} query={query} setQuery={v => { setQuery(v); setLimit(5) }}>
      {choose => <><p>{identified.length ? idle.length + ' of ' + plural(identified.length, 'project') + ' unchanged for ' + days + '+ days.'
        : 'Include your projects in a scan to check activity.'} Nerion checks edits, Git activity and builds. Simply opening a project may leave no record.</p>
      {atThirty > 0 && <button className={link} onClick={() => { onDays(30); choose('suggested'); setQuery('') }}>
        Check {plural(atThirty, 'project')} at 30+ days
      </button>}</>}
    </GroupTools>
    {!term && filter === 'all' && (suggested > 0
      ? <button className="group-suggestion" onClick={() => show('suggested')}>
          <span>Review inactive projects</span><ChevronRight size={14} />
        </button>
      : <p className="group-status">No suggestions at {days}+ days</p>)}
    {!filtered.length && <p className="group-status">No matching projects.</p>}
    {filtered.slice(0, limit).map(p => <Project key={p.id} project={p} {...props} open={opened === p.id}
      toggle={() => setOpened(opened === p.id ? undefined : p.id)} />)}
    <More remaining={filtered.length - limit} onClick={() => setLimit(n => n + 8)} />
  </div>
}
