import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react'
import { DEFAULT_IDLE_DAYS, IDLE_OPTIONS } from '../utils/project-dependencies'
import { formatSize } from '../utils/format'

export const plural = (n: number, what: string) => n.toLocaleString() + ' ' + what + (n === 1 ? '' : 's')

export const link = 'rounded text-[11px] font-medium text-blue-400 hover:text-blue-300 focus-visible:outline-blue-400'
export const displayPath = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/)/, '~')

export function titleFor(p: { root?: string | null; name: string }) {
  if (p.root && /^(?:code|backend|frontend|server|client|renderer|api|web|app|ios|android)$/i.test(p.name)) {
    return p.root.split(/[\\/]/).slice(-2).join(' / ')
  }
  return p.name
}

export function More({ remaining, onClick }: { remaining: number; onClick: () => void }) {
  if (remaining <= 0) return null
  return <button type="button" className={link + ' py-2'} onClick={onClick}>
    Show {Math.min(remaining, 8)} more{remaining > 8 && ' · ' + remaining.toLocaleString() + ' left'}
  </button>
}

export function GroupTools({ name, query, setQuery, filter, options, visible, show, days, onDays, children }: {
  name: string; query: string; setQuery: (query: string) => void
  filter: string; options: Record<string, string>; visible?: Set<string>; show: (filter: string) => void
  days: number; onDays: (days: number) => void; children?: (choose: (value: string) => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const choose = (value: string) => { show(value); setOpen(false) }
  return <>
    <div className="group-tools">
      <label><Search size={14} /><input type="search" value={query} aria-label={'Search ' + name}
        placeholder={'Search ' + name} onChange={e => setQuery(e.target.value)} /></label>
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <SlidersHorizontal size={14} />{open ? 'Done' : 'Filters'}
      </button>
    </div>
    {open && <div className="group-settings">
      <strong>Inactive for at least</strong>
      <div role="group" aria-label="Days since last use or change" className="group-days">
        {IDLE_OPTIONS.map(day => <button key={day} type="button" aria-pressed={day === days}
          aria-label={day + ' days'} onClick={() => onDays(day)}>{day}d</button>)}
      </div>
      <strong>Show</strong>
      <div role="group" aria-label={'Filter ' + name} className="group-modes">
        {Object.entries(options).filter(([key]) => !visible || visible.has(key)).map(([key, text]) => <button key={key} type="button"
          aria-pressed={filter === key} onClick={() => choose(key)}>{text}</button>)}
      </div>
      {children?.(choose)}
    </div>}
    {!open && (filter !== 'all' || days !== DEFAULT_IDLE_DAYS) && <div className="group-current">
      {filter !== 'all' && <button type="button" aria-label={'Clear filter ' + options[filter]} onClick={() => show('all')}>{options[filter]}<X size={12} /></button>}
      {days !== DEFAULT_IDLE_DAYS && <button type="button" aria-label="Reset the number of days" onClick={() => onDays(DEFAULT_IDLE_DAYS)}>{days}+ days<X size={12} /></button>}
    </div>}
  </>
}

export function GroupHeading({ title, tip, amount, note, tone, open, toggle, selected }: {
  title: string; tip?: string; amount: number; note: string; tone: 'check' | 'keep' | 'suggested' | 'plain'
  open: boolean; toggle: () => void; selected: number
}) {
  const Chevron = open ? ChevronDown : ChevronRight
  return <button type="button" className="group-heading" title={tip || title} aria-expanded={open} onClick={toggle}>
    <Chevron size={15} />
    <span><strong>{title}</strong><small data-tone={tone}>{note}
      {!!selected && <span> · {selected} selected</span>}</small></span>
    <span>{formatSize(amount)}</span>
  </button>
}
