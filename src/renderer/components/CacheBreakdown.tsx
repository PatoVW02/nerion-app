import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { separateReview, type Bucket, type CacheCoverage, type CacheLine } from '../utils/cache-coverage'
import type { ReviewRequest } from '../utils/cleanup-review'
import { formatSize } from '../utils/format'
import './cache-breakdown.css'

interface Props {
  coverage: CacheCoverage
  onBack: () => void
  premium: boolean
  canReview: boolean
  onReview: (request: ReviewRequest) => void
  onQuick: () => void
  onRefresh: () => void
}

const labels = { quick: 'Quick review', check: 'Check first', keep: 'Kept aside' }
const buckets: Bucket[] = ['quick', 'check', 'keep']

function Line({ line, review }: { line: CacheLine; review?: () => void }) {
  const [limit, setLimit] = useState(12)
  return <li className="cache-line">
    <details>
      <summary>
        <ChevronRight size={14} />
        <strong>{line.name}</strong>
        <span>{formatSize(line.sizeKB)}</span>
      </summary>
      <div className="cache-sources">
        {line.examples.slice(0, limit).map(path => <code key={path}><bdi>{path}</bdi></code>)}
        {line.examples.length > limit && <button type="button" className="scan-link"
          onClick={() => setLimit(n => n + 25)}>Show more</button>}
      </div>
    </details>
    <p>{line.reason}</p>
    {review && <button type="button" className="scan-button" aria-label={'Review ' + line.name}
      onClick={review}>Review</button>}
  </li>
}

export function CacheBreakdown({ coverage, onBack, premium, canReview, onReview, onQuick, onRefresh }: Props) {
  const { total, totals, lines, running, partial } = coverage
  const openApps = lines.filter(line => line.running).map(line => line.name)
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => { back.current?.focus({ preventScroll: true }) }, [])
  return <main className="scan-page cache-page scrollbar-dark" aria-label="Cache breakdown">
    <div className="scan-inner">
      <header>
        <button type="button" className="scan-link" onClick={onBack} ref={back}><ArrowLeft size={15} />Overview</button>
        <button type="button" className="scan-link" onClick={onRefresh}><RefreshCw size={14} />Recheck apps</button>
      </header>
      <h1>{formatSize(total)} <span>in Caches</span></h1>
      <p>Only Quick review selects files for you. Open any group to see what’s inside.</p>
      <div className="cache-meter" aria-hidden>
        {buckets.map(key => <div key={key} data-bucket={key} style={{ width: 100 * totals[key] / total + '%' }} />)}
      </div>
      <ul className="cache-totals" aria-label="Scanned cache sizes">
        {buckets.map(key => <li key={key} data-bucket={key}>
          {labels[key]} <strong>{formatSize(totals[key])}</strong>
        </li>)}
      </ul>
      {partial && <p className="scan-caution" role="status">Nerion couldn’t check every cache. Sizes only include the files it could measure.</p>}
      {running > 0 && <p className="cache-running" role="status">
        Quit {openApps.join(' and ')} and choose Recheck apps to check {formatSize(running)} of web caches.
      </p>}
      {!premium ? <p>Review groups with Premium or check individual files in the storage map.</p>
        : !canReview && <p>Close Smart Clean to review one group here. Your choices will be saved.</p>}
      {buckets.map(bucket => totals[bucket] > 0 && <section key={bucket} data-bucket={bucket}>
        <h2>{labels[bucket]}</h2>
        {bucket === 'check' && coverage.limitedProjects && <p className="cache-limit">
          Some projects couldn’t be checked. Include your project folders in Scan options to check for active use.
        </p>}
        <ul>{lines.filter(line => line.bucket === bucket).map(line => {
          const review = bucket === 'quick' ? onQuick : bucket === 'keep' ? undefined : () => {
            const request = separateReview(line)
            if (request) onReview(request)
          }
          return <Line key={line.name + line.reason} line={line} review={premium && canReview ? review : undefined} />
        })}</ul>
      </section>)}
      <p>These totals include files you may want to keep. Review shows how much space your choices could free up.</p>
    </div>
  </main>
}
