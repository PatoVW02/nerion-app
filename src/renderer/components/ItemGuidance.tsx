import { useEffect, useState } from 'react'
import { ChevronRight, Shield, Sparkles } from 'lucide-react'
import { itemExplanation } from '../utils/item-explanation'
import { activeMatches } from '../utils/shared-cache-review'
import { DEFAULT_IDLE_DAYS } from '../utils/project-dependencies'
import type { CacheItem } from '../utils/cache-groups'
import { plural } from './CleanupGroupControls'
import { CacheDetails } from './SharedCacheEvidence'
import type { DiskEntry } from '../types'
import { type AnalysisMode, type AnalysisResult } from '../../shared/analysis'
import { cautions, storageGuide, storageLabels, withCaution, type Caution, type StorageGuide } from '../../shared/storage-guide'

interface Props {
  entry: DiskEntry
  homeDir: string | null
  scanComplete: boolean
  caution?: Caution
}

// Prefer a concrete reason to generic advice, without changing eligibility.
function cleanupAdvice(guide: StorageGuide | null, caution?: Caution, cache?: CacheItem, detail?: string) {
  if (caution) return 'Contains ' + cautions[caution] + '. Smart Clean skips this folder.'
  if (cache?.blocked) return cache.blocked
  if (guide?.kind === 'keep') return guide.impact
  if (detail) return detail
  const evidence = cache?.evidence
  if (evidence?.fragment) return 'This Gradle download didn’t finish. Check whether a project still needs it.'
  if (guide?.kind === 'build' || evidence?.kind === 'generated')
    return 'Let builds finish first. The next build may take longer.'
  if (guide?.kind === 'download') return 'Keep this for offline use. Downloading it again may require signing in.'
  if (guide?.kind === 'dependency') return 'Check for local edits. You may need to reinstall these packages.'
  return guide?.impact ?? 'Check the contents and make sure you can get this item back.'
}

export function LocalGuidance({ entry, homeDir, scanComplete, caution, cache, cacheDays = DEFAULT_IDLE_DAYS, detail }: Props & {
  cache?: CacheItem; cacheDays?: number; detail?: string
}) {
  const guide = withCaution(cache?.guide ?? storageGuide(entry.path, entry.isDir, homeDir), caution)
    ?? (detail ? null : itemExplanation(entry, homeDir))
  const evidence = cache?.evidence
  const inUse = evidence && activeMatches(evidence, cacheDays, Date.now()).length > 0
  const kind = cache?.blocked || inUse ? 'keep' : evidence?.kind === 'unknown' ? 'review' : guide?.kind ?? 'review'
  const label = inUse ? 'Keep for active projects' : kind === 'review' ? 'Check first'
    : kind === 'dependency' ? 'Project packages' : storageLabels[kind]
  const advice = cleanupAdvice(guide, caution, cache, detail)
  return (
    <section className="local-guidance" aria-label="Cleanup advice">
      <h3><Shield size={15} />Cleanup advice
        <span data-kind={kind}>{label}</span>
      </h3>
      <p>{advice}</p>
      {!scanComplete && <p className="info-warning">Scan incomplete. The size may be too low.</p>}
      {entry.hardlinkDuplicate && <p className="info-warning">This file has another name. Removing it may free no space.</p>}
      {evidence && <CacheDetails evidence={evidence} days={cacheDays} />}
    </section>
  )
}

export function AnalysisAnswer({ result }: { result: Extract<AnalysisResult, { ok: true }> }) {
  const { purpose, impact, check } = result.explanation
  const files = result.contextFiles
  return <div className="ai-answer">
    <p>{purpose}</p>
    <details>
      <summary>
        <ChevronRight size={14} aria-hidden />Impact and checks
        <span>{files.length ? 'Used ' + plural(files.length, 'file') : 'File details only'}</span>
      </summary>
      <p><strong>What could change</strong> · {impact}</p>
      <p><strong>Check first</strong> · {check}</p>
      <small>{files.length > 0 && <>{files.join(' · ')} · </>}{result.model}</small>
    </details>
  </div>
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
        if (current) setResult({ ok: false, error: 'AI couldn’t answer.' })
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
    <h3><Sparkles size={15} />AI summary <span>{cloud ? 'Nerion Cloud' : mode ? 'Local Ollama' : ''}</span></h3>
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
      {result?.ok && <AnalysisAnswer result={result} />}
    </div>
  </section>
}
