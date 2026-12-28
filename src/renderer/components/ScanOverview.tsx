import { ScanReportButton } from './ScanReport'
import { useMemo } from 'react'
import { ArrowRight, CheckCircle2, ChevronRight, File, Folder, Info, Sparkles, TriangleAlert } from 'lucide-react'
import type { DiskEntry, ScanIssue, ScanSummaryV1 } from '../types'
import { formatSize } from '../utils/format'
import { largestEntries, scanStatus } from '../utils/scan-overview'
import type { CacheCoverage } from '../utils/cache-coverage'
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
  categories: string[]
  onReview: () => void
  onClean: () => void
  onMap: () => void
  onExplore: (entry: DiskEntry) => void
  onRetry: () => void
}

export function ScanOverview({ homeDir, scanName, scope, scanning, scannedCount, summary, issues, protectedOnly, entries, temporary, coverage, onBreakdown,
  windows, permanent, premium, changed, cleaning, draft, categories, onReview, onClean, onMap, onExplore, onRetry }: Props) {
  const largest = useMemo(() => scanning ? [] : largestEntries(entries), [entries, scanning])
  if (scanning) return <ScanningLoader scannedCount={scannedCount} folderName={scope} />
  const status = scanStatus(summary)
  const stopped = status === 'cancelled' || status === 'failed'
  const size = temporary.reduce((sum, entry) => sum + entry.sizeKB, 0)
  const label = windows ? 'temporary files' : 'app caches'
  const review = size > 0 && premium && !cleaning
  const scanAgain = changed || stopped
  const title = changed ? 'Cleanup finished' : status === 'failed' ? 'Scan stopped' : status === 'cancelled' ? 'Scan cancelled'
    : cleaning ? 'Review by category' : draft && premium && !size ? 'Continue your review'
    : size > 0 ? <>{formatSize(size)} <span>{coverage ? 'for quick review' : 'in ' + label}</span></>
    : largest.length ? 'Explore your storage' : status === 'partial' ? 'No sizes available' : 'No files found'
  const detail = changed ? 'Scan again to update folder sizes and suggestions.'
    : stopped ? 'Scan again for a full picture. No files were removed.'
    : cleaning ? premium ? 'Choose what to include. Review shows how much space you could recover.'
      : 'Preview the suggestions in each category. You can also use the storage map to select files yourself.'
    : draft && premium && !size ? 'Your Smart Clean choices are saved for this scan. Pick up where you left off.'
    : size > 0 ? windows ? 'Apps use these for work in progress. Keep files you’re still using.'
      : 'Apps store these files to load faster. They may run more slowly while rebuilding them.'
    : coverage ? 'Quick review didn’t find caches to suggest. See which files Nerion left out and why.'
    : largest.length ? 'Quick review didn’t find temporary files to suggest. Start with the largest folders below.'
      : 'Try another folder or change the scan options.'
  const action = scanAgain ? { label: 'Scan again', run: onRetry }
    : review ? { label: windows ? 'Review temporary files' : 'Review caches', run: onReview }
    : draft && premium ? { label: 'Resume Smart Clean', run: onClean }
    : largest.length ? { label: 'Browse files', run: onMap }
    : { label: 'Scan again', run: onRetry }
  return <main className="scan-page results" aria-label="Scan overview">
    <div className="scan-inner">
      <div className="scan-kicker" role="status">
        {status === 'partial'
          ? <ScanReportButton homeDir={homeDir} windows={windows} summary={summary} issues={issues} protectedOnly={protectedOnly} />
          : status === 'complete' ? <CheckCircle2 size={16} className="scan-success" /> : <TriangleAlert size={16} className="scan-caution" />}
        <strong title={scope}>{scanName}{status === 'partial' && !protectedOnly ? ' · Partial results' : ''}</strong>
        {stopped && <ScanReportButton homeDir={homeDir} windows={windows} summary={summary} issues={issues} protectedOnly={false} />}
        <span>{scannedCount.toLocaleString()} {scannedCount === 1 ? 'item' : 'items'} checked</span>
      </div>
      <div className="result-lead">
        <div>
          <h1>{title}</h1>
          <p>{detail}</p>
        </div>
        {!cleaning && <button type="button" className="scan-button primary"
          onClick={action.run}>
          {action.label}<ArrowRight size={15} />
        </button>}
      </div>
      {!scanAgain && review && <p className={'review-consequence' + (permanent ? ' scan-caution' : '')}>
        <Info size={14} />{permanent ? 'Permanent deletion is on. You’ll confirm before files are deleted.'
          : windows ? 'Space becomes available after you empty the Recycle Bin.' : 'Space becomes available after you empty the Trash.'}
      </p>}
      {coverage && !cleaning && <button className="cache-explain" type="button" onClick={onBreakdown}>
        <span><strong>{formatSize(coverage.total)} in Caches</strong>
          {coverage.total > size && <small>{formatSize(coverage.total - size)} outside quick review</small>}
        </span>
        <span>See breakdown <ChevronRight size={15} /></span>
      </button>}
      {largest.length > 0 && !changed && <section className="largest" aria-label="Largest locations">
        <div className="largest-title">
          <h2>Largest locations</h2>
          <span>Scanned size</span>
        </div>
        <div className="largest-list">
          {largest.map((entry) => {
            const Icon = entry.isDir ? Folder : File
            return <button type="button" key={entry.path} title={entry.path} onClick={() => onExplore(entry)}>
              <Icon size={17} />
              <span className="location-name"><bdi>{entry.name}</bdi></span>
              <span className="location-meter" aria-hidden><span style={{ width: entry.sizeKB / largest[0].sizeKB * 100 + '%' }} /></span>
              <span className="location-size">{formatSize(entry.sizeKB)}</span>
              <ChevronRight size={15} />
            </button>
          })}
        </div>
        <p>Open a location to look inside. These sizes include files you may want to keep.</p>
      </section>}
      {!scanAgain && !cleaning && action.run !== onClean && <button type="button" className="more-clean" onClick={onClean}>
        <Sparkles size={18} />
        <span>
          <strong>{premium ? draft ? 'Resume Smart Clean' : 'Review more in Smart Clean' : 'Preview Smart Clean'}</strong>
          <small>{categories.length ? categories.join(' · ') : 'Check for files left behind by removed apps'}</small>
        </span>
        <ChevronRight size={16} />
      </button>}
    </div>
  </main>
}
