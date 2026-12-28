import { AnalysisSection, LocalGuidance } from './ItemGuidance'
import { useState, useEffect } from 'react'
import { DiskEntry, ItemStats } from '../types'
import { formatSize } from '../utils/format'

// ─── Icons ───────────────────────────────────────────────────────────────────

function FolderIcon() {
  return (
    <svg className="w-7 h-7 text-blue-400" fill="currentColor" viewBox="0 0 20 20">
      <path d="M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
    </svg>
  )
}

function FileIcon() {
  return (
    <svg className="w-7 h-7 text-zinc-400" fill="currentColor" viewBox="0 0 20 20">
      <path
        fillRule="evenodd"
        d="M4 4a2 2 0 012-2h4.586A2 2 0 0112 2.586L15.414 6A2 2 0 0116 7.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4z"
        clipRule="evenodd"
      />
    </svg>
  )
}

// ─── Detail row ───────────────────────────────────────────────────────────────

function DetailRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-4 px-4 py-2.5">
      <span className="text-xs text-zinc-500 w-20 shrink-0 pt-px">{label}</span>
      <span className={`text-xs text-zinc-300 break-all leading-relaxed ${mono ? 'font-mono' : ''}`}>
        {value}
      </span>
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

interface InfoModalProps {
  entry: DiskEntry
  onClose: () => void
  onTrash: (entry: DiskEntry) => void
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(iso))
}

export function InfoModal({ entry, onClose, onTrash }: InfoModalProps) {
  const [stats, setStats] = useState<ItemStats | null>(null)
  const [home, setHome] = useState<string | null>(null)
  const [premium, setPremium] = useState(false)

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    setStats(null)
    let current = true
    window.electronAPI.getHomeDir().then(setHome).catch(() => {})
    window.electronAPI.getLicense().then(info => setPremium(info.active)).catch(() => {})
    window.electronAPI.getItemStats(entry.path).then(result => {
      if (current && !('error' in result)) setStats(result)
    }).catch(() => {})
    return () => { current = false }
  }, [entry.path])

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-6"
      onClick={onClose}
    >
      <div
        className="glass-popover border rounded-t-2xl sm:rounded-2xl w-full sm:w-[500px] sm:max-w-full max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-4 px-6 pt-6 pb-5">
          <div className="w-14 h-14 rounded-2xl bg-zinc-800 border border-white/5 flex items-center justify-center shrink-0">
            {entry.isDir ? <FolderIcon /> : <FileIcon />}
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-[15px] font-semibold text-zinc-100 truncate leading-tight">
              {entry.name}
            </h2>
            <p className="text-sm text-zinc-500 mt-1">
              {formatSize(entry.sizeKB)}
              <span className="mx-1.5 text-zinc-700">·</span>
              {entry.isDir ? 'Folder' : 'File'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-500 hover:text-zinc-200 transition-colors shrink-0"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Scrollable body */}
        <div className="scrollbar-dark flex-1 overflow-y-auto min-h-0 px-6 pb-2 flex flex-col gap-5">

          {/* Details */}
          <div className="rounded-xl border border-white/[0.06] divide-y divide-white/[0.06] overflow-hidden">
            <DetailRow label="Path" value={entry.path} mono />
            {stats ? (
              <>
                <DetailRow label="Modified" value={formatDate(stats.modified)} />
                <DetailRow label="Created"  value={formatDate(stats.created)} />
                {!entry.isDir && <DetailRow label="File size" value={`${stats.sizeBytes.toLocaleString()} bytes`} />}
              </>
            ) : (
              <div className="px-4 py-3 flex items-center gap-2 text-xs text-zinc-600">
                <div className="w-3 h-3 rounded-full border border-transparent border-t-zinc-600 animate-spin" />
                Loading…
              </div>
            )}
          </div>

          <LocalGuidance entry={entry} homeDir={home} scanComplete={false} />
          {premium &&
            <AnalysisSection key={entry.path} entry={entry} scanComplete={false} />}
        </div>

        {/* Footer actions */}
        <div className="flex items-center justify-end gap-2 px-6 py-4 mt-2 border-t border-white/[0.06]">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-sm text-zinc-300 transition-colors"
          >
            Keep
          </button>
          <button
            onClick={() => { onTrash(entry); onClose() }}
            className="px-4 py-2 rounded-lg bg-red-600/80 hover:bg-red-600 text-sm text-white font-medium transition-colors"
          >
            Move to Trash
          </button>
        </div>
      </div>
    </div>
  )
}
