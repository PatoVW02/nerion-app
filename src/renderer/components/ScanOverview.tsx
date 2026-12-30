import { useMemo } from 'react'
import { ArrowRight, CheckCircle2, ChevronRight, File, Folder, Layers3, TriangleAlert } from 'lucide-react'
import type { DiskEntry, ScanIssue, ScanSummaryV1 } from '../types'
import { formatSize } from '../utils/format'
import { largestEntries, scanStatus } from '../utils/scan-overview'
import type { CacheCoverage } from '../utils/cache-coverage'
import { ScanReportButton } from './ScanReport'
import { ScanningLoader } from './ScanningLoader'

interface Props {
  homeDir: string | null
  scanName: string
  scope: string
  scanning: boolean
  scannedCount: number
  summary: ScanSummaryV1 | null
  issues: ScanIssue[]
  protectedOnly: boolean
  entries: DiskEntry[]
  temporary: DiskEntry[]
  coverage: CacheCoverage | null
  onBreakdown: () => void
  windows: boolean
  permanent: boolean
  premium: boolean
  changed: boolean
  cleaning: boolean
  draft: boolean
  onReview: () => void
  onMap: () => void
  onExplore: (entry: DiskEntry) => void
  onRetry: () => void
}

function QuickReview({ temporary, coverage, windows, premium, permanent, draft, cleaning, onReview, onBreakdown }:
  Pick<Props, 'temporary' | 'coverage' | 'windows' | 'premium' | 'permanent' | 'draft' | 'cleaning' | 'onReview' | 'onBreakdown'>) {
  const size = temporary.reduce((sum, entry) => sum + entry.sizeKB, 0)
  if (!coverage && (!size || cleaning)) return null
  const canReview = premium && !cleaning && size > 0
  const label = windows ? 'Temporary files' : 'App caches'
  const consequence = permanent ? 'Permanent deletion is on. You’ll confirm before deleting.'
    : windows ? 'Empty the Recycle Bin to free space.' : 'Empty the Trash to free space.'

  return <section className="quick-review" aria-label={label}>
    <Layers3 className="review-symbol" size={21} aria-hidden />
    <div>
      <h2>{size > 0 ? <><strong>{formatSize(size)}</strong> {cleaning ? 'selected' : coverage ? 'to review' : 'in ' + label.toLowerCase()}</>
        : draft ? 'No caches selected' : 'No caches for quick review'}</h2>
      {coverage && <div className="cache-context">
        <span>{formatSize(coverage.total)} in app caches</span>
        <button type="button" className="scan-link" onClick={onBreakdown}>
          See breakdown <ChevronRight size={14} aria-hidden />
        </button>
      </div>}
      {canReview && permanent && <p className="scan-caution">{consequence}</p>}
    </div>
    {canReview && <button type="button" className="scan-button primary" onClick={onReview}
      aria-description={consequence} title={consequence}>
      {windows ? 'Review temporary files' : 'Review caches'}<ArrowRight size={15} aria-hidden />
    </button>}
  </section>
}

export function ScanOverview(props: Props) {
  const { homeDir, scanName, scope, scanning, scannedCount, summary, issues, protectedOnly, entries,
    windows, changed, cleaning, onMap, onExplore, onRetry } = props
  const largest = useMemo(() => scanning || changed ? [] : largestEntries(entries), [entries, scanning, changed])
  if (scanning) return <ScanningLoader folderName={scope} onExplore={onMap} />

  const status = scanStatus(summary)
  const stopped = status === 'cancelled' || status === 'failed'
  const notice = changed ? 'Cleanup finished' : status === 'failed' ? 'Scan stopped' : status === 'cancelled' ? 'Scan cancelled'
    : !largest.length ? status === 'partial' ? 'No sizes available' : 'No files found' : null
  const report = status === 'partial' || status === 'failed' || (stopped && issues.length > 0)

  return <main className="scan-page results" aria-label="Scan overview">
    <div className="scan-inner">
      <div className="scan-kicker" role="status">
        {report ? <ScanReportButton homeDir={homeDir} windows={windows} summary={summary} issues={issues}
          protectedOnly={status === 'partial' && protectedOnly} />
          : stopped ? <TriangleAlert size={16} className="scan-caution" aria-hidden />
          : <CheckCircle2 size={16} className="scan-success" aria-hidden />}
        <strong title={scope}>{scanName}{status === 'partial' && !protectedOnly ? ' · Partial results' : ''}</strong>
        <span>{scannedCount.toLocaleString()} {scannedCount === 1 ? 'item' : 'items'} checked</span>
      </div>

      {notice && <div className="result-notice">
        <div>
          <h1>{notice}</h1>
          <p>{changed ? 'Scan again to update sizes.' : stopped ? 'No files were removed.' : 'Try another folder or change the scan options.'}</p>
        </div>
        {!cleaning && <button type="button" className="scan-button primary" onClick={onRetry}>Scan again</button>}
      </div>}

      {largest.length > 0 && <section className="largest" aria-label="Top storage items">
        <div className="largest-title">
          {notice ? <h2>Top storage items</h2> : <h1>Top storage items</h1>}
          <button type="button" className="scan-link" onClick={onMap} title="Open the storage map">
            {entries.length > largest.length ? 'View all' : 'Open map'} <ArrowRight size={15} aria-hidden />
          </button>
        </div>
        <div className="largest-list">
          {largest.map((entry) => {
            const Icon = entry.isDir ? Folder : File
            return <button type="button" key={entry.path} title={entry.path} onClick={() => onExplore(entry)}>
              <Icon size={17} aria-hidden />
              <span className="location-name"><bdi>{entry.name}</bdi></span>
              <span className="location-meter" aria-hidden><span style={{ width: entry.sizeKB / largest[0].sizeKB * 100 + '%' }} /></span>
              <span className="location-size">{formatSize(entry.sizeKB)}</span>
              <ChevronRight size={15} aria-hidden />
            </button>
          })}
        </div>
      </section>}

      {!changed && !stopped && <QuickReview {...props} />}
    </div>
  </main>
}
