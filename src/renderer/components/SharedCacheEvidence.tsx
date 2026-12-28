import { activeMatches } from '../utils/shared-cache-review'
import type { CacheItem, CacheReview } from '../utils/cache-groups'
import { formatSize } from '../utils/format'
import { displayPath, link, plural, titleFor } from './CleanupGroupControls'

export function SharedSummary({ reviews, older, show, filter }: {
  reviews: CacheReview[]; older: number; show: (value: string) => void; filter: string
}) {
  const survey = reviews.find(g => g.survey)?.survey
  if (!survey || !older) return null
  const keep = reviews.reduce((s, g) => s + g.keepSharedKB, 0)
  const first = reviews.reduce((s, g) => s + g.reviewFirstKB, 0)
  const generated = reviews.reduce((s, g) => s + g.generatedKB, 0)
  if (survey.coverage === 'pending') return <p>Checking which projects use these files…</p>
  const row = (value: string, label: string, amount: number) => amount > 0 && <button
    type="button" className="shared-choice"
    aria-pressed={filter === value} onClick={() => show(filter === value ? 'all' : value)}>
    <span>{label}</span>
    <span className="shrink-0 tabular-nums">{formatSize(amount)}</span>
  </button>
  return <div className="shared-options">
    {row('first', 'No version match', first)}
    {row('generated', 'Generated files', generated)}
    {row('linked', 'Keep for active projects', keep)}
    {row('uncertain', 'Check manually', older - keep - first - generated)}
    <p className="mt-1">{survey.coverage === 'missing'
      ? 'Include Development projects in Quick Scan, or scan the project folder and its caches together.'
      : survey.coverage === 'partial' ? 'Nerion couldn’t check some project files. Review any versions it couldn’t match.'
      : plural(survey.checked, 'project file') + ' checked. Other projects may still need these files.'}</p>
  </div>
}

export function ProjectEvidence({ item, group }: { item: CacheItem; group: CacheReview }) {
  const evidence = item.evidence
  if (!evidence) return null
  const now = Date.now()
  const active = activeMatches(evidence, group.days, now)
  const first = group.reviewFirst.includes(item)
  const linked = active.length > 0
  const generated = group.generated.includes(item)
  const headline = evidence.blocked ? 'Keep' : generated ? 'Review' : first ? 'Review first' : linked ? 'Keep' : evidence.matches.length ? 'Project match' : 'Manual review'
  const detail = evidence.source ?? (evidence.kind === 'pinned' ? 'version match' : evidence.kind === 'related' ? 'possible use' : '')
  return <div className="mt-1 pl-5 text-[11px] leading-relaxed text-zinc-400">
    <span className={first || generated ? 'text-emerald-300' : linked ? 'text-blue-300' : 'text-amber-300'}>
      {headline}{detail && ' · ' + detail}
    </span>
    <p>{evidence.reason}</p>
    {evidence.matches.length > 0 && <details className="mt-1">
      <summary className={link + ' cursor-pointer break-words'}>
        {evidence.matches.slice(0, 2).map(m => m.owner.root ? titleFor(m.owner) : 'Unassigned project').join(', ')}
        {evidence.matches.length > 2 && ' +' + (evidence.matches.length - 2)}
      </summary>
      <div className="mt-1 max-h-36 overflow-y-auto">
        {evidence.matches.map(m => {
          const changed = m.owner.changed
          return <div key={m.file} className="mb-1 break-all">
            <p className="text-zinc-300">{displayPath(m.file)}</p>
            <p>{changed && changed <= now / 1000
              ? (active.includes(m) ? 'Active' : 'Older project') + ' · changed ' + new Date(changed * 1000).toLocaleDateString()
              : 'Last change unknown'}</p>
          </div>
        })}
      </div>
    </details>}
  </div>
}
