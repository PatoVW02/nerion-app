import { useEffect, useMemo, useState } from 'react'
import type { CacheActivity, CacheActivityRequest } from '../../shared/cache-activity'
import type { StorageSuggestion } from '../../shared/cleanup-candidates'
import type { createProjectIndex } from '../utils/project-dependencies'
import type { CacheReferences } from '../../shared/cache-references'
import { sharedReview } from '../utils/shared-cache-review'
import { cacheSources, groupCaches } from '../utils/cache-groups'

export function useCacheGroups(
  items: StorageSuggestion[], index: ReturnType<typeof createProjectIndex>, home: string | null, open: boolean, refreshToken = 0,
) {
  const { sources, request } = useMemo(() => cacheSources(items, home), [items, home])
  const [survey, setSurvey] = useState<{ scanId: string; value: CacheReferences | null } | null>(null)
  const scanId = index.scanId
  const hasTools = sources.some(s => s.scope.kind === 'tool')
  useEffect(() => {
    if (!scanId || !open || !hasTools || survey?.scanId === scanId) return
    let active = true
    void window.electronAPI.cacheReferences(scanId).then(value => {
      if (active) setSurvey({ scanId, value })
    }).catch(() => {
      if (active) setSurvey({ scanId, value: null })
    })
    return () => { active = false }
  }, [scanId, hasTools, open, survey])
  const evidence = useMemo(() => sharedReview(index, home,
    scanId && survey?.scanId === scanId ? survey.value : undefined), [index, home, scanId, survey])

  // The scanner already sends directory activity. Only individual download
  // archives lack timestamps. Read at most two at once, once per opened scan.
  const [archiveInfo, setArchiveInfo] = useState<{ request: CacheActivityRequest; dates: Map<string, number> } | null>(null)
  useEffect(() => {
    if (!open || archiveInfo?.request === request) return
    const archives = sources.filter(s => !s.item.entry.isDir && s.scope.kind === 'tool' && !s.item.caution).slice(0, 96)
    if (!archives.length) return
    const dates = new Map<string, number>()
    let active = true
    async function worker() {
      while (active && archives.length) {
        const path = archives.shift()!.item.entry.path
        try {
          const stats = await window.electronAPI.getItemStats(path)
          if ('modified' in stats) {
            const seconds = Math.floor(Date.parse(stats.modified) / 1000)
            if (Number.isSafeInteger(seconds) && seconds > 0) dates.set(path, seconds)
          }
        } catch { /* Do not infer inactivity without a date. */ }
      }
    }
    void Promise.all([worker(), worker()]).then(() => {
      if (active) setArchiveInfo({ request, dates })
    })
    return () => { active = false }
  }, [request, sources, open, archiveInfo])

  const [snapshot, setSnapshot] = useState<{ request: CacheActivityRequest; activity: CacheActivity; open: boolean } | null>(null)
  useEffect(() => {
    if ((!open || !request.apps.length) && !request.derived.length) {
      setSnapshot(null)
      return
    }
    let active = true
    let busy = false
    const refresh = async () => {
      if (busy) return
      busy = true
      if (open && request.apps.length) setSnapshot(null)
      let activity: CacheActivity
      try {
        activity = await window.electronAPI.cacheActivity(open ? request : { apps: [], derived: request.derived })
      } catch {
        activity = { apps: {}, workspaces: [] }
      }
      if (active) setSnapshot({ request, activity, open })
      busy = false
    }
    void refresh()
    if (open) window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [request, open, refreshToken])
  const activity = snapshot?.request === request && (!open || snapshot.open) ? snapshot.activity : null
  const dates = archiveInfo?.request === request ? archiveInfo.dates : undefined
  return useMemo(() => groupCaches(sources, index, activity, dates, evidence), [sources, index, activity, dates, evidence])
}
