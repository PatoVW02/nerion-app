import type { AppPlatform } from './platform'
import { normalizePathForPlatform } from './policy'

export const DOWNLOAD_AGE_DAYS = 30

export type DownloadFinding = {
  path: string
  stamp: string
  ageDays: number
} & (
  | { kind: 'duplicate'; keeper: string; keeperStamp: string }
  | { kind: 'installer' | 'image' | 'partial' }
)

export interface DownloadReport {
  findings: DownloadFinding[]
  limited: boolean
}

export function inDownloads(path: string, home: string | null, platform: AppPlatform): boolean {
  if (!home) return false
  const separator = platform === 'windows' ? '\\' : '/'
  const key = normalizePathForPlatform(path, platform).toLowerCase()
  const root = normalizePathForPlatform(home + '/Downloads', platform).toLowerCase()
  return key === root || key.startsWith(root + separator)
}
