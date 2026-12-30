import { useEffect, useRef, useState } from 'react'
import { Activity, LayoutDashboard, PanelsTopLeft, RefreshCw, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { ResultsView } from '../utils/scan-overview'
import { createPace } from '../utils/scan-progress'
import { scanCount } from './ScanningLoader'

interface Props {
  view: ResultsView
  onView: (view: ResultsView) => void
  scanning: boolean
  scanName: string
  scannedCount: number
  estimatedItems: number | null
  premium: boolean
  cleaning: boolean
  draft?: boolean
  canRescan: boolean
  onScan: () => void
  onCancelScan: () => void
  onOptions: () => void
  onSmartClean: () => void
}

type LiveProps = Pick<Props, 'scanName' | 'scannedCount' | 'estimatedItems'>

function ScanActivity({ scanName, scannedCount, estimatedItems }: LiveProps) {
  const latest = useRef({ scannedCount, estimatedItems })
  useEffect(() => {
    latest.current = { scannedCount, estimatedItems }
  }, [scannedCount, estimatedItems])
  const [progress, setProgress] = useState({ percent: null as number | null, label: 'Estimating…', seconds: 0 })
  useEffect(() => {
    const started = performance.now()
    const sample = createPace()
    const timer = window.setInterval(() => {
      const seconds = (performance.now() - started) / 1000
      const { scannedCount, estimatedItems } = latest.current
      setProgress({ ...sample(scannedCount, estimatedItems, seconds), seconds: Math.floor(seconds) })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])
  const { percent, label, seconds } = progress
  const elapsed = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  return <>
    <div className="scan-track" role="progressbar" aria-label={scanName + ' progress'}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={percent === null ? label : 'About ' + percent + '% complete, ' + label}>
      {percent === null ? <div className="scan-search" /> : <>
        <div className="scan-fill" style={{ transform: 'scaleX(' + percent / 100 + ')' }} />
        <div className="scan-tip" style={{ transform: 'translateX(' + (percent - 100) + '%)' }} />
      </>}
    </div>
    <div className="scan-live" title={'Time elapsed: ' + elapsed}>
      <div className="scan-running">
        <Activity size={19} aria-hidden="true" />
        <span role="status">{scanName}<span className="sr-only"> in progress</span></span>
        {percent !== null && <strong>{percent}%</strong>}
        <span className="scan-remaining">{label}</span>
      </div>
      <span className="scan-count">{scanCount(scannedCount)}</span>
    </div>
  </>
}

export function BottomBar({ view, onView, scanning, scanName, scannedCount, estimatedItems, premium, cleaning, draft, canRescan,
  onScan, onCancelScan, onOptions, onSmartClean }: Props) {
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'
  return <footer className="scan-bar glass-bar">
    <div className="scan-views" role="group" aria-label="Results view">
      <button type="button" aria-pressed={view === 'overview'} onClick={() => onView('overview')}
        aria-keyshortcuts="Meta+1 Control+1" title={'Overview (' + mod + '1)'}>
        <LayoutDashboard size={15} />Overview
      </button>
      <button type="button" aria-pressed={view === 'map'} onClick={() => onView('map')}
        aria-keyshortcuts="Meta+2 Control+2" title={'Storage map (' + mod + '2)'}>
        <PanelsTopLeft size={16} />Storage map
      </button>
    </div>
    {scanning ? <>
      <ScanActivity scanName={scanName} scannedCount={scannedCount} estimatedItems={estimatedItems} />
      <button type="button" className="scan-button" onClick={onCancelScan}>Cancel scan</button>
    </> : <>
      <button type="button" title="Choose a new scan or change folders" onClick={onOptions}>
        <SlidersHorizontal size={15}/>Scan options
      </button>
      {canRescan && <button type="button" title={'Repeat ' + scanName} onClick={onScan}>
        <RefreshCw size={15}/>Scan again
      </button>}
      <button type="button" className="scan-button smart" onClick={onSmartClean} aria-pressed={cleaning}
        title="Review files by category, including downloads and developer projects">
        <Sparkles size={15}/>{!premium ? 'Preview Smart Clean' : draft && !cleaning ? 'Resume Smart Clean' : 'Smart Clean'}
      </button>
    </>}
  </footer>
}
