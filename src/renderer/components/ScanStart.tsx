import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ChartNoAxesColumn, FolderOpen, HardDrive, ShieldCheck, SlidersHorizontal, X, Zap } from 'lucide-react'
import type { DriveSpace } from '../types'
import type { FileScanMode } from '../utils/scan-state'
import { scanLocation } from '../utils/scan-overview'
import './scan.css'

type Props = {
  windows: boolean
  firstRun: boolean
  setup: () => void
  dismiss: () => void
  status: 'loading' | 'ready' | 'error'
  folders: string[]
  covered: number
  path: string
  customPath: boolean
  choose: () => void
  reset: () => void
  edit: () => void
  retry: () => void
  scan: (mode: FileScanMode) => void
  resume?: () => void
}

function capacity(bytes: number) {
  const unit = bytes >= 1e12 ? 1e12 : bytes >= 1e9 ? 1e9 : 1e6
  const amount = (bytes / unit).toLocaleString(undefined, { maximumFractionDigits: unit === 1e12 ? 2 : 1 })
  return amount + (unit === 1e12 ? ' TB' : unit === 1e9 ? ' GB' : ' MB')
}

function DriveMeter({ windows }: { windows: boolean }) {
  const [drive, setDrive] = useState<DriveSpace | null>(null)
  useEffect(() => {
    let stale = false
    const refresh = () => {
      window.electronAPI.getDriveSpace().then(value => { if (!stale) setDrive(value) })
        .catch(() => { if (!stale) setDrive(null) })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { stale = true; window.removeEventListener('focus', refresh) }
  }, [])
  const used = drive ? (drive.total - drive.available) / drive.total : 0
  return <header className="drive-header">
    <div className="scan-kicker"><HardDrive size={16} />{windows ? 'Your home drive' : 'Mac storage'}</div>
    {drive ? <>
      <div className="capacity-label">
        <h1>{capacity(drive.available)} <span>available</span></h1>
        <span>{capacity(drive.total)} total</span>
      </div>
      <div className="capacity-track" role="meter" aria-label="Storage in use"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * used)}>
        <div style={{ width: (used * 100) + '%' }} />
      </div>
      <p>{capacity(drive.total - drive.available)} in use</p>
    </> : <h1>Manage your storage</h1>}
  </header>
}

export function ScanStart({ windows, firstRun, setup, dismiss, folders, covered, status, path, customPath,
  edit, scan, choose, reset, retry, resume }: Props) {
  const ready = status === 'ready'
  return <main className="scan-page" aria-label="Scan options">
    <div className="scan-inner">
      {resume && <button type="button" className="scan-link scan-return" onClick={resume}><ArrowLeft size={15} />Back to results</button>}
      <DriveMeter windows={windows} />
      <section className="scan-choices" aria-label="Choose a scan">
        <div className="scan-choice">
          <div className="scan-symbol"><Zap size={23} /></div>
          <div className="scan-details">
            <h2>Free up space</h2>
            <p>Check selected folders for cleanup suggestions.</p>
            {ready && <div className="scan-scope">
              {folders.length > 0 && <span title={folders.join(' · ')}>{folders.length} {folders.length === 1 ? 'folder' : 'folders'}</span>}
              <button type="button" onClick={edit} className="scan-link">
                <SlidersHorizontal size={13} />{folders.length ? 'Edit folders' : 'Choose folders to start'}
              </button>
            </div>}
          </div>
          <button type="button" className="scan-button primary" disabled={!ready || !folders.length}
            onClick={() => scan('quick')}>Start Quick Scan <ArrowRight size={15} /></button>
        </div>
        <div className="scan-choice">
          <div className="scan-symbol map"><ChartNoAxesColumn size={24} /></div>
          <div className="scan-details">
            <h2>Explore storage</h2>
            <p>Map a drive or folder to see what takes up space.</p>
            {ready && <div className="scan-scope">
              <span className="scope-path" title={path + (folders.length ? ' · Includes ' + covered + ' of ' + folders.length + ' Quick Scan folders' : '')}>
                <bdi>{scanLocation(path)}</bdi>
              </span>
              <button type="button" onClick={choose} className="scan-link"><FolderOpen size={14} />{customPath ? 'Change' : 'Choose folder'}</button>
              {customPath && <button type="button" onClick={reset} className="scan-link" aria-label="Reset to default drive">Reset</button>}
            </div>}
          </div>
          <button type="button" className="scan-button" disabled={!ready || !path}
            onClick={() => scan('deep')}>Start Deep Scan <ArrowRight size={15} /></button>
        </div>
      </section>
      {status === 'error' ? <p role="alert" className="scan-note">Couldn’t load scan settings.
        <button type="button" className="scan-link" onClick={retry}>Try again</button>
      </p> : <p className="scan-note" role="status"><ShieldCheck size={15} />
        {!ready ? 'Loading scan settings…' : resume
          ? 'A new scan replaces your results and selections. Scanning never deletes files.'
          : 'Scanning never deletes files. You choose what to remove.'}
      </p>}
      {firstRun && <div className="scan-setup">
        <span>Ready to scan. You can set up notifications and AI later.</span>
        <button type="button" className="scan-link" onClick={setup}>Optional setup</button>
        <button type="button" className="scan-link" onClick={dismiss} aria-label="Dismiss setup suggestion"><X size={16}/></button>
      </div>}
    </div>
  </main>
}
