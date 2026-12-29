import { useMemo, useState } from 'react'
import { ChevronRight, FolderOpen, Info } from 'lucide-react'
import type { DiskEntry } from '../types'
import { visibleCacheGroups, type CacheReview } from '../utils/cache-groups'
import { formatSize } from '../utils/format'
import { CacheDetails, SharedSummary } from './SharedCacheEvidence'
import { displayPath, GroupHeading, GroupTools, link, plural, titleFor } from './CleanupGroupControls'

interface Props {
  inspectedPath?: string
  groups: CacheReview[]
  days: number
  setDays: (value: number) => void
  selected: ReadonlySet<string>
  disabled: boolean
  onToggle: (path: string) => void
  onInfo: (entry: DiskEntry) => void
  onReveal: (path: string) => void
}

const date = (time: number) => new Date(time * 1000).toLocaleDateString(undefined, {
  day: 'numeric', month: 'short', year: 'numeric',
})

function explanation(g: CacheReview) {
  if (g.running) return 'Running now. Quit the app before clearing its cache.'
  if (g.status === 'keep') return g.problem ?? 'You can’t select these caches right now. See why below.'
  if (g.status === 'shared') return 'Keep caches linked to recently changed projects. Check the others for running builds and offline use.'
  if (g.status === 'unknown') return g.problem ?? 'Nerion couldn’t tell when you last used these files. Check them first.'
  if (g.status === 'recent') return 'Recent activity. Keep these caches for now.'
  return g.type === 'app' ? 'This app and its caches show no recent use. Choose only files the app can make again.'
    : 'This project and its caches haven’t changed recently. Let any builds finish first.'
}

type VisibleGroup = ReturnType<typeof visibleCacheGroups>[number]

export function CacheRow({ row, open, toggle, ...props }: Omit<Props, 'groups' | 'days' | 'setDays'> & {
  row: VisibleGroup; open: boolean; toggle: () => void
}) {
  const { group: g, items, amount, linkedKB } = row
  const selected = items.filter(i => !i.blocked && props.selected.has(i.entry.path)).length
  const subset = items.length < g.items.length
  const single = items.length === 1 ? items[0] : undefined
  const allLinked = items.every(i => i.active.length > 0)
  const keep = g.running || g.status === 'keep' || g.status === 'recent' || linkedKB > 0
  const activity = g.ageDays ? plural(g.ageDays, 'day') + ' ago' : 'today'
  const note = g.running ? 'Keep · app running' : allLinked ? 'Keep for active projects'
    : g.status === 'keep' ? 'Keep · can’t check' : g.status === 'recent' ? 'Keep · active ' + activity
    : g.suggestedKB ? 'Suggested · inactive for ' + plural(g.ageDays ?? 0, 'day')
    : g.survey?.coverage === 'pending' ? 'Checking projects…'
    : linkedKB ? 'Keep ' + formatSize(linkedKB) + ' for active projects'
    : g.type === 'tool' ? 'Shared · check first' : 'Check first · last use unknown'

  return <div className="group-block">
    <GroupHeading title={g.type === 'project' ? titleFor(g) : g.name} tip={g.root} amount={amount}
      note={note} tone={keep ? 'keep' : g.suggestedKB ? 'suggested' : 'check'} open={open}
      toggle={toggle} selected={selected} />
    {open && <div className="group-inside">
      <details className="group-evidence">
        <summary>Why this suggestion?</summary>
        {g.root && <p>{displayPath(g.root)}</p>}
        {g.ownerDate && <p>{g.type === 'app' ? 'Last used' : 'Project changed'} {date(g.ownerDate)}</p>}
        {!subset && g.cacheDate && <p>Latest cache change {date(g.cacheDate)}</p>}
        <p>{explanation(g)}</p>
        {g.availableKB < g.sizeKB && <p>{formatSize(g.sizeKB - g.availableKB)} excluded</p>}
        {single && <p>{displayPath(single.entry.path)}</p>}
      </details>
      {items.map(item => {
        const { entry, guide, advice, blocked, changed } = item
        return <div key={entry.path} data-inspected={props.inspectedPath === entry.path} className="cache-item border-t border-white/[0.06] py-2">
          <div className="flex items-start gap-2">
            <input type="checkbox" aria-label={'Select ' + entry.path} disabled={props.disabled || !!blocked}
              className="mt-0.5 shrink-0 accent-blue-500" checked={!blocked && props.selected.has(entry.path)}
              onChange={() => props.onToggle(entry.path)} />
            <button type="button" onClick={() => props.onInfo(entry)} title={entry.path} className="min-w-0 flex-1 text-left">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-xs font-medium text-zinc-200">{item.evidence?.fragment ? 'Unfinished Gradle download' : guide.title}</span>
                <Info size={13} className="self-center" />
                {!single && <span className="ml-auto shrink-0 tabular-nums text-zinc-300">{formatSize(entry.sizeKB)}</span>}
              </span>
              {!single && <span className="group-path" title={entry.path}>{displayPath(entry.path)}</span>}
              <span className="cache-advice" data-tone={advice.tone} title={advice.detail}>{advice.label}</span>
              {blocked && <span> · {advice.detail}</span>}
              {!single && !!changed && changed > 0 && !blocked && <span title="Cache changed"> · {date(changed)}</span>}
            </button>
            <button onClick={() => props.onReveal(entry.path)} className="mt-0.5 hover:text-zinc-100"
              aria-label={'Show in folder ' + entry.path} title="Show in folder"><FolderOpen size={14} /></button>
          </div>
          {item.evidence && <CacheDetails evidence={item.evidence} active={item.active} />}
        </div>
      })}
    </div>}
  </div>
}

export function BuildCacheGroups(props: Props) {
  const { days, setDays } = props
  const [opened, setOpened] = useState<string>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const reviews = props.groups
  const suggested = reviews.filter(g => g.suggestedKB > 0)
  const total = suggested.reduce((sum, g) => sum + g.suggestedKB, 0)
  const older = reviews.reduce((sum, g) => sum + g.olderSharedKB, 0)
  const term = query.trim().toLowerCase()
  const show = (value: string) => { setFilter(value); setOpened(undefined) }
  const grouped = ['older', 'linked', 'olderLinked', 'first', 'generated', 'uncertain'].includes(filter)
  const filtered = useMemo(() => visibleCacheGroups(reviews, filter, term, props.selected),
    [reviews, filter, term, props.selected])
  const shorter = !total && [30, 14].find(d => d < days && reviews.some(g =>
    g.status === 'recent' && g.ageDays !== null && g.ageDays >= d))

  const generated = reviews.reduce((sum, g) => sum + g.generatedKB, 0)
  const unmatched = reviews.reduce((sum, g) => sum + g.reviewFirstKB, 0)
  const suggestedFilter = total ? 'idle' : generated ? 'generated' : unmatched ? 'first' : 'older'
  const recommended = total || generated || unmatched || older
  const label = total ? 'Suggested caches' : generated ? 'Review generated files'
    : unmatched ? 'Review unmatched versions' : 'Check older shared caches'
  return <div className="group-browser">
    <GroupTools visible={new Set(['all', 'selected', ...reviews.flatMap(g => [g.status, g.type]),
      ...(reviews.some(g => g.items.some(i => i.active.length)) ? ['linked'] : [])])} name="caches" days={days} onDays={setDays}
      filter={filter} show={show} query={query} setQuery={setQuery}
      options={{ all: 'All', idle: 'Suggested', selected: 'Selected', project: 'Projects', app: 'Apps', tool: 'Shared tools',
        recent: 'Recent', running: 'Running', unknown: 'Unknown', keep: 'Unavailable', older: 'Older shared',
        first: 'No version match', generated: 'Generated files', linked: 'Active projects', olderLinked: 'Older · active projects', uncertain: 'Check first' }}>
      {choose => <><p>Suggestions depend on when you used apps or changed projects.</p>
      {shorter && <button className={link} onClick={() => { setDays(shorter); choose('idle'); setQuery('') }}>
        Check suggestions at {shorter}+ days
      </button>}
      {older > 0 && <div className="shared-summary">
        <button type="button" className="shared-heading" aria-pressed={filter === 'older'}
          onClick={() => choose(filter === 'older' ? 'all' : 'older')}>
          <span>Shared · unchanged for {days}+ days</span><span>{formatSize(older)}</span>
        </button>
        <SharedSummary reviews={reviews} older={older} show={choose} filter={filter} />
      </div>}</>}
    </GroupTools>
    {filter === 'all' && !term && (recommended
      ? <button className="group-suggestion" onClick={() => show(suggestedFilter)}>
          <span>{label}</span><ChevronRight size={14} />
        </button>
      : <p className="group-status">No suggestions at {days}+ days</p>)}
    {!filtered.length && <p className="group-status">No matching caches.</p>}
    {filtered.map(row => <CacheRow key={row.group.id} row={row} {...props}
      open={opened === row.group.id || (!opened && grouped && filtered.length === 1)}
      toggle={() => setOpened(opened === row.group.id || (!opened && grouped && filtered.length === 1) ? 'closed' : row.group.id)} />)}
  </div>
}
