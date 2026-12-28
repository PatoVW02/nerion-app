import { useEffect, useState } from 'react'
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react'
import { itemExplanation } from '../utils/item-explanation'
import { activeMatches } from '../utils/shared-cache-review'
import { DEFAULT_IDLE_DAYS } from '../utils/project-dependencies'
import type { CacheItem } from '../utils/cache-groups'
import { displayPath, plural } from './CleanupGroupControls'
import type { DiskEntry } from '../types'
import { type AnalysisMode, type AnalysisResult } from '../../shared/analysis'
import { storageGuide, storageLabels, withCaution, type Caution } from '../../shared/storage-guide'

interface Props {
  entry: DiskEntry
  homeDir: string | null
  scanComplete: boolean
  caution?: Caution
}

export function LocalGuidance({ entry, homeDir, scanComplete, caution, cache, cacheDays = DEFAULT_IDLE_DAYS, detail }: Props & {
  cache?: CacheItem; cacheDays?: number; detail?: string
}) {
  const guide = withCaution(cache?.guide ?? storageGuide(entry.path, entry.isDir, homeDir), caution)
    ?? (detail ? null : itemExplanation(entry, homeDir))
  const evidence = cache?.evidence
  const inUse = evidence && activeMatches(evidence, cacheDays, Date.now()).length > 0
  const kind = cache?.blocked || inUse ? 'keep' : evidence?.kind === 'unknown' ? 'review' : guide?.kind ?? 'review'
  const rebuild = kind === 'build'
  const Icon = rebuild ? RefreshCw : AlertTriangle
  return (
    <section className="local-guidance rounded-xl bg-white/[0.03] border border-white/[0.06] p-3 text-xs leading-relaxed">
      <h3 className={rebuild ? 'text-blue-300' : 'text-amber-300'}><Icon size={15} />{inUse ? 'Keep for active projects' : storageLabels[kind]}</h3>
      {(evidence?.source || guide?.title) && <h4>{evidence?.source ?? guide?.title}</h4>}
      <p>{evidence?.kind === 'generated' && !evidence.fragment ? 'Wait for running builds to finish. Your next build may take longer.'
        : guide?.impact ?? 'Check what’s inside and how to get it back before you remove it.'}</p>
      {cache?.blocked && cache.blocked !== guide?.impact && <p className="text-amber-300">{cache.blocked}</p>}
      {detail && <p>{detail}</p>}
      {evidence && <>
        {evidence.reason !== cache?.blocked && <p>{evidence.reason}</p>}
        {evidence.matches.length > 0 && <details>
          <summary>{plural(evidence.matches.length, 'matching project file')}</summary>
          {evidence.matches.map(m => <p key={m.file} title={m.file}>{displayPath(m.file)}</p>)}
        </details>}
      </>}
      {!scanComplete && <p className="text-amber-300">Nerion couldn’t scan everything. Some files may be missing from the total.</p>}
      {entry.hardlinkDuplicate && <p className="text-amber-300">Another name points to the same file. Removing this one may not free up space.</p>}
    </section>
  )
}

export function AnalysisSection({ entry, scanComplete, caution }: Omit<Props, 'homeDir'>) {
  const [mode, setMode] = useState<AnalysisMode | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const api = window.electronAPI

  useEffect(() => {
    let current = true
    api.getSettings().then(settings => {
      if (!current) return
      const provider = settings.aiMode
      if (provider !== 'ollama' && provider !== 'cloud') return
      setMode(provider)
      setEnabled(settings.automaticAnalysis === provider)
    }).catch(() => {
      if (current) setResult({ ok: false, error: 'Check your AI settings.' })
    })
    return () => { current = false }
  }, [api])

  const { path, isDir, sizeKB } = entry
  useEffect(() => {
    if (!mode || !enabled || attempt < 0) return
    let current = true, started = false
    setResult(null)
    // Skip items the user only passes through while browsing.
    const timer = window.setTimeout(async () => {
      started = true
      try {
        const response = await api.analyzeItem({ path, isDir, sizeKB, scanComplete, mode, caution })
        if (current) setResult(response)
      } catch {
        if (current) setResult({ ok: false, error: 'AI couldn’t answer. You can still use Nerion’s tips above.' })
      }
    }, 480)
    return () => {
      current = false
      window.clearTimeout(timer)
      if (started) api.cancelAnalysis()
    }
  }, [api, mode, enabled, path, isDir, sizeKB, scanComplete, caution, attempt])

  async function enable() {
    if (!mode) return
    try {
      await api.setAiMode(mode, true)
      setEnabled(true)
    } catch {
      setResult({ ok: false, error: 'Could not turn on AI. Check Settings.' })
    }
  }

  if (!mode && !result) return null
  const cloud = mode === 'cloud'
  return <section className="auto-explanation" aria-label="AI explanation">
    <h3><Sparkles size={15} />AI explanation <span>{cloud ? 'Nerion Cloud' : mode ? 'Local Ollama' : ''}</span></h3>
    {mode && !enabled && <details>
      <summary>Turn on automatic explanations</summary>
      <p>When you open Info, Nerion shares the item’s location, file details and a little text from up to five project or cache files with {cloud ? 'Nerion and OpenAI' : 'Ollama on this device'}. Sensitive text may still be included. You can change the AI in Settings.</p>
      <button type="button" onClick={enable}>Enable {cloud ? 'Cloud AI' : 'local AI'} for Info</button>
    </details>}
    <div aria-live="polite">
      {enabled && !result && <p role="status">Checking this item… <button type="button" onClick={() => {
        api.cancelAnalysis()
        setResult({ ok: false, error: 'Stopped checking this item.' })
        setAttempt(-1)
      }}>Cancel</button></p>}
      {result && !result.ok && <p>{result.error} {enabled &&
        <button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button>}</p>}
      {result?.ok && <>
        <p>{result.explanation.purpose}</p>
        <p><strong>What could change</strong> · {result.explanation.impact}</p>
        <p><strong>Check first</strong> · {result.explanation.check}</p>
        {result.contextFiles.length ? <details>
          <summary>Used text from {result.contextFiles.length} {result.contextFiles.length === 1 ? 'file' : 'files'} · {result.model}</summary>
          <p>{result.contextFiles.join(' · ')}</p>
        </details> : <small>File details only · {result.model}</small>}
      </>}
    </div>
  </section>
}
