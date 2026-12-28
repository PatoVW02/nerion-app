import { useEffect, useState } from 'react'
import { LayoutDashboard, PanelsTopLeft, RefreshCw, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { ResultsView } from '../utils/scan-overview'

interface Props {
  view: ResultsView
  onView: (view: ResultsView) => void
  scanning: boolean
  scanName: string
  premium: boolean
  cleaning: boolean
  canRescan: boolean
  onScan: () => void
  onCancelScan: () => void
  onOptions: () => void
  onSmartClean: () => void
}

function ScanElapsed() {
  const [start] = useState(() => performance.now())
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return <span role="timer" aria-label="Time elapsed" title="Time elapsed">
    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
  </span>
}

export function BottomBar({ view, onView, scanning, scanName, premium, cleaning, canRescan,
  onScan, onCancelScan, onOptions, onSmartClean }: Props) {
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'
  return <footer className="scan-bar glass-bar" data-scanning={scanning}>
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
      <div className="scan-trail" aria-hidden="true" />
      <div className="scan-running">
        <span role="status">{scanName} in progress</span>
        <ScanElapsed />
      </div>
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
        <Sparkles size={15}/>{premium ? 'Smart Clean' : 'Preview Smart Clean'}
      </button>
    </>}
  </footer>
}
