import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Copy, File, Folder, FolderOpen, Info, LockKeyhole, Minus, Plus, X } from 'lucide-react'
import type { Caution } from '../../shared/storage-guide'
import { detectRuntimePlatform } from '../../shared/platform'
import { PathText } from './CleanupGroupControls'
import { AnalysisSection, LocalGuidance } from './ItemGuidance'
import type { DiskEntry, ItemStats } from '../types'
import type { Inspection } from '../utils/inspector'
import type { ReviewedCacheItem } from '../utils/cache-groups'
import { formatSize } from '../utils/format'
import type { Protection } from '../../shared/protection'

interface InfoPanelProps {
  entry: DiskEntry
  homeDir: string | null
  protection: Protection | null
  scanComplete: boolean
  settingsOpen: boolean
  caution?: Caution
  cache?: ReviewedCacheItem
  dependencyDetail?: string
  inspection?: Inspection
  paired: boolean
  escapeEnabled: boolean
  isSelected: boolean
  isPremium: boolean
  onClose: () => void
  onToggleSelect: (entry: DiskEntry) => void
  onUpgrade: () => void
}

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const date = (value: string) => Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : 'Unknown'

function FileDetails({ entry }: { entry: DiskEntry }) {
  const [stats, setStats] = useState<ItemStats | null>(null)
  const [statsError, setStatsError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [feedback, setFeedback] = useState('')
  const location = useRef<HTMLElement>(null)
  const finder = detectRuntimePlatform() === 'macos' ? 'Show in Finder' : 'Show in folder'
  useEffect(() => {
    let current = true
    setStatsError(false)
    window.electronAPI.getItemStats(entry.path).then(result => {
      if (!current) return
      if ('error' in result) setStatsError(true)
      else setStats(result)
    }).catch(() => { if (current) setStatsError(true) })
    return () => { current = false }
  }, [entry.path, attempt])
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2400)
    return () => window.clearTimeout(timer)
  }, [feedback])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(entry.path)
      setFeedback('Copied')
    } catch {
      if (location.current) window.getSelection()?.selectAllChildren(location.current)
      setFeedback('Copy the selected path manually.')
    }
  }

  return <section className="file-details" aria-label="File details">
    <div className="location-line">
      <h3>Location</h3>
      <button type="button" className="icon-action" onClick={copy} title="Copy path" aria-label="Copy path">
        {feedback === 'Copied' ? <Check size={15} /> : <Copy size={15} />}
      </button>
      <button type="button" onClick={() => window.electronAPI.revealInFileManager(entry.path)
        .catch(() => setFeedback('Couldn’t reveal this item.'))}><FolderOpen size={14} />{finder}</button>
    </div>
    <code dir="ltr" ref={location}><PathText path={entry.path} /></code>
    <span role="status">{feedback}</span>
    {stats ? <dl>
      <dt>Modified</dt><dd>{date(stats.modified)}</dd>
      <dt>Created</dt><dd>{date(stats.created)}</dd>
      {!entry.isDir && <><dt>File size</dt><dd>{stats.sizeBytes.toLocaleString()} bytes</dd></>}
    </dl> : statsError ? <p role="status">Nerion couldn’t read the file details. <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
      : <p role="status">Reading file details…</p>}
  </section>
}

export function InfoPanel({ entry, protection, homeDir, scanComplete, settingsOpen, caution, cache, dependencyDetail, inspection, paired,
  escapeEnabled, isSelected, isPremium, onClose, onToggleSelect, onUpgrade }: InfoPanelProps) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => { close.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (!escapeEnabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[data-clean-menu]')) return
      if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, escapeEnabled])

  // While paired the only valid target is the Smart Clean draft.
  const selected = paired ? !!inspection?.selected : isSelected
  const blocked = protection ? protection.title
    : paired && !isPremium ? 'Smart Clean is in preview mode.'
    : cache?.blocked && !selected ? 'Nerion can’t clean this cache.'
    : paired && !inspection?.toggle ? inspection?.blocked ?? 'Checking this item…'
    : !selected && caution ? 'Keep this item' : undefined
  const target = paired ? 'Smart Clean' : 'selection'
  const Icon = entry.isDir ? Folder : File
  return <section className="inspector-panel info-panel" aria-label="Item info">
    <header className="inspector-head">
      <Info size={18} className="head-symbol" /><h2>Item info</h2>
      <button type="button" ref={close} className="icon-action" title="Close Info" aria-label="Close Info" onClick={onClose}>
        <X size={17} />
      </button>
    </header>
    <div className="panel-page info-body scrollbar-dark">
      <div className="info-identity">
        <Icon size={30} strokeWidth={1.5} />
        <div><h3>{entry.name}</h3>
          <p><strong>{formatSize(entry.sizeKB)}</strong> · {entry.isDir ? 'Folder' : 'File'}
            {inspection?.category && ' · ' + inspection.category}</p>
        </div>
      </div>
      <FileDetails key={entry.path} entry={entry} />
      {protection ? <section className="local-guidance" aria-label="Cleanup advice">
        <h3><LockKeyhole size={15} />{protection.title}</h3>
        <p>{protection.reason}</p>
      </section> : <LocalGuidance entry={entry} homeDir={homeDir} scanComplete={scanComplete}
        caution={caution} cache={cache} detail={inspection?.detail ?? dependencyDetail} />}
      {isPremium && !settingsOpen && <AnalysisSection key={entry.path} entry={entry} scanComplete={scanComplete} caution={caution} />}
      {!isPremium && <button type="button" className="ai-summary" onClick={onUpgrade}>
        <LockKeyhole size={15} />Unlock AI analysis <ChevronRight size={15} />
      </button>}
    </div>
    <footer className="inspector-foot">
      {blocked ? <div className="locked-action" role="status"><LockKeyhole size={14} />{blocked}</div> :
        <button type="button" className={'panel-action ' + (selected || cache?.advice.tone === 'keep' ? 'secondary' : paired ? 'paired-action' : 'primary')}
          onClick={() => paired ? inspection?.toggle?.() : onToggleSelect(entry)}>
          {selected ? <Minus size={16} /> : <Plus size={16} />}
          {selected ? 'Remove from ' : 'Add to '}{target}
        </button>}
    </footer>
  </section>
}
