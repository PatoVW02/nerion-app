import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { CacheEvidence } from '../utils/shared-cache-review'
import type { CacheReview, ReviewedCacheItem } from '../utils/cache-groups'
import { formatSize } from '../utils/format'
import { displayPath, PathText, plural, titleFor } from './CleanupGroupControls'

export function SharedSummary({ reviews, older, show, filter }: {
  reviews: CacheReview[]; older: number; show: (value: string) => void; filter: string
}) {
  const survey = reviews.find(g => g.survey)?.survey
  if (!survey || !older) return null
  const keep = reviews.reduce((s, g) => s + g.olderLinkedKB, 0)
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
    {row('olderLinked', 'Keep for active projects', keep)}
    {row('uncertain', 'Check manually', older - keep - first - generated)}
    <p className="mt-1">{survey.coverage === 'missing'
      ? 'Include Development projects in Quick Scan, or scan the project folder and its caches together.'
      : survey.coverage === 'partial' ? 'Nerion couldn’t check some project files. Review any versions it couldn’t match.'
      : plural(survey.checked, 'project file') + ' checked. Other projects may still need these files.'}</p>
  </div>
}

const projectDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

// A shared cache can match hundreds of projects. Only build the list when
// requested, then show every match directly in the panel's own scroll area.
type Details = { evidence: CacheEvidence; active: ReviewedCacheItem['active'] }
export function CacheDetails({ evidence, active }: Details) {
  const [open, setOpen] = useState(false)
  if (!evidence.matches.length) return <details className="group-evidence">
    <summary>Cache details</summary>
    {evidence.source && <p>{evidence.source}</p>}
    <p>{evidence.reason}</p>
  </details>
  return <div className="related-projects">
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <ChevronRight size={14} aria-hidden />Related projects
      <span>{evidence.matches.length.toLocaleString()}</span>
    </button>
    {open && <ProjectList evidence={evidence} active={active} />}
  </div>
}

function ProjectList({ evidence, active: matches }: Details) {
  const now = Date.now()
  const active = new Set(matches)
  return <>
    <p>{evidence.source && <>{evidence.source} · </>}{evidence.reason}</p>
    <ul>
      {evidence.matches.map(match => {
        const { owner, file } = match
        const changed = owner.changed
        const known = changed && changed <= now / 1000
        return <li key={file}>
          <div>
            <strong><bdi>{owner.root ? titleFor(owner) : 'Unknown project'}</bdi></strong>
            <span data-active={active.has(match)}>{known
              ? (active.has(match) ? 'Active' : 'Older') + ' · ' + projectDate.format(changed * 1000)
              : 'Last change unknown'}</span>
          </div>
          <bdi title={file}><PathText path={displayPath(file)} /></bdi>
        </li>
      })}
    </ul>
  </>
}
