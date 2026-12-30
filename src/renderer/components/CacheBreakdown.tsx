import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronRight, LockKeyhole, Minus, RefreshCw, Search } from 'lucide-react'
import type { DiskEntry } from '../types'
import type { CacheCoverage, CacheLine, CacheSelection } from '../utils/cache-coverage'
import { formatSize } from '../utils/format'
import './cache-breakdown.css'

interface Props {
  coverage: CacheCoverage
  selected: ReadonlySet<string>
  choices: CacheSelection
  premium: boolean
  onChoose: (items: DiskEntry[], include: boolean) => void
  onBack: () => void
  onReview: () => void
  onUpgrade: () => void
  onRefresh: () => void
}

const sections = [
  ['quick', 'Recommended'],
  ['check', 'Check first'],
  ['keep', 'Better to keep'],
  ['locked', 'Unavailable'],
] as const
const relative = (path: string) => path.slice(path.indexOf('/Library/Caches/') + '/Library/Caches/'.length)
const sum = (items: { sizeKB: number }[]) => items.reduce((total, item) => total + item.sizeKB, 0)

function filterLines(lines: CacheLine[], term: string) {
  if (!term) return lines
  return lines.flatMap(line => {
    if (line.name.toLowerCase().includes(term)) return [line]
    const match = (file: { path: string }) => relative(file.path).toLowerCase().includes(term)
    const entries = line.entries.filter(match)
    const unavailable = line.unavailable.filter(match)
    const sizeKB = sum(entries) + sum(unavailable)
    return sizeKB ? [{ ...line, entries, unavailable, sizeKB }] : []
  }).sort((a, b) => b.sizeKB - a.sizeKB)
}

function CheckBox({ name, checked, mixed, toggle }: {
  name: string; checked: boolean; mixed: boolean; toggle: () => void
}) {
  return <button type="button" role="checkbox" className="cache-check" aria-label={name}
    aria-checked={mixed ? 'mixed' : checked} onClick={toggle}>
    <span>{mixed ? <Minus size={13} aria-hidden /> : checked ? <Check size={13} aria-hidden /> : null}</span>
  </button>
}

function CacheRow({ line, selected, partial, onChoose, searching, sharedReason }: {
  line: CacheLine; partial: ReadonlySet<string>; searching: boolean; sharedReason: boolean
} & Pick<Props, 'selected' | 'onChoose'>) {
  const [expanded, setExpanded] = useState(searching)
  const id = useId()
  const { entries, name, reason, unavailable } = line
  const count = entries.filter(item => selected.has(item.path)).length
  const all = entries.length > 0 && count === entries.length
  const mixed = !all && (count > 0 || entries.some(item => partial.has(item.path)))
  const title = line.bucket === 'quick' ? entries.length + (entries.length === 1 ? ' app cache' : ' app caches') : name
  return <li>
    <div className="cache-row">
      {line.locked ? <LockKeyhole className="cache-lock" size={15} aria-label="Unavailable" />
        : <CheckBox name={title} checked={all} mixed={mixed} toggle={() => onChoose(entries, !all)} />}
      <button type="button" className="cache-toggle" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        onClick={() => setExpanded(value => !value)}>
        <span><strong>{title}</strong>{!sharedReason && <small>{reason}</small>}</span>
        <span className="cache-size">{formatSize(line.sizeKB)}</span>
        <ChevronRight size={15} aria-hidden />
      </button>
    </div>
    {expanded && <ul id={id} className="cache-files" aria-label={title}>
      {entries.map(item => {
        const checked = selected.has(item.path)
        const some = partial.has(item.path)
        const label = relative(item.path)
        return <li key={item.path}>
          <CheckBox name={label} checked={checked} mixed={some} toggle={() => onChoose([item], !checked)} />
          <bdi title={item.path}>{label}</bdi>
          {some && <small>Part selected</small>}
          <span className="cache-size">{formatSize(item.sizeKB)}</span>
        </li>
      })}
      {unavailable.map(item => <li key={item.path}>
        <bdi title={item.path}>{relative(item.path)}</bdi>
        <span className="cache-size">{formatSize(item.sizeKB)}</span>
      </li>)}
    </ul>}
  </li>
}

export function CacheBreakdown({ coverage, selected, choices, premium, onChoose, onBack, onReview, onUpgrade, onRefresh }: Props) {
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => { back.current?.focus({ preventScroll: true }) }, [])
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const lines = useMemo(() => filterLines(coverage.lines, term), [coverage.lines, term])
  const count = choices.request.entries.length
  const recommended = coverage.lines.find(line => line.bucket === 'quick')
  const hasChoice = coverage.lines.some(line => line.entries.length)
  return <main className="cache-page" aria-label="Cache breakdown">
    <div className="scan-page cache-scroll scrollbar-dark">
      <div className="scan-inner">
        <header>
          <button type="button" className="scan-link" onClick={onBack} ref={back}><ArrowLeft size={15} />Overview</button>
          <button type="button" className="scan-link" onClick={onRefresh}><RefreshCw size={14} />Recheck apps</button>
        </header>
        <div className="cache-title">
          <h1 title="~/Library/Caches">App caches <span>{formatSize(coverage.total)} found</span></h1>
          <label><Search size={15} aria-hidden />
            <input type="search" aria-label="Find a cache" placeholder="Find a cache" value={query}
              onChange={e => setQuery(e.target.value)} />
          </label>
        </div>
        {coverage.partial && <p className="scan-caution" role="status">Sizes include only the files Nerion could check.</p>}
        {!term && !recommended && <p>No caches recommended right now.</p>}
        {!lines.length && <p role="status">No matching caches</p>}
        {sections.map(([key, label]) => {
          const rows = lines.filter(line => (line.locked ? 'locked' : line.bucket) === key)
          if (!rows.length) return null
          const sharedReason = rows.length > 1 && rows.every(row => row.reason === rows[0].reason)
          return <section key={key} data-bucket={key} aria-label={label}>
            <h2>{label}{rows.length > 1 && <span>{formatSize(sum(rows))}</span>}</h2>
            {sharedReason && <p>{rows[0].reason}</p>}
            {key === 'check' && coverage.limitedProjects && <p>Some projects weren’t checked. Keep files you need offline.</p>}
            <ul className="cache-list">
              {rows.map(line => <CacheRow key={JSON.stringify([line.name, line.reason, !!term])} line={line}
                searching={!!term} selected={selected} partial={choices.partial} sharedReason={sharedReason} onChoose={onChoose} />)}
            </ul>
          </section>
        })}
      </div>
    </div>
    <footer className="scan-page cache-footer">
      <div className="scan-inner">
        {!hasChoice ? <p role="status">No caches available to clean.</p> : <>
          <div role="status">{count ? <><strong>{formatSize(choices.sizeKB)}</strong> · {count.toLocaleString()} selected</> : 'Nothing selected'}</div>
          {count ? <button type="button" className="scan-link" onClick={() => onChoose(choices.request.entries, false)}>Clear</button>
            : recommended && <button type="button" className="scan-link" onClick={() => onChoose(recommended.entries, true)}>Use recommended</button>}
          <button type="button" className="scan-button primary" disabled={!count} onClick={premium ? onReview : onUpgrade}>
            {premium ? 'Review caches' : 'Unlock Premium review'} <ArrowRight size={15} aria-hidden />
          </button>
        </>}
      </div>
    </footer>
  </main>
}
