// Only these dependency signals cross IPC. Never return manifest text or URLs.
export type CacheSignal = 'gradle' | 'android' | 'java' | 'robolectric' | 'react' | 'hermes' |
  'node' | 'electron' | 'pnpm' | 'playwright' | 'hyperframes' | 'dotslash' | 'swift' | 'pods' | 'python' | 'pyinstaller'

export interface CacheReference {
  path: string
  tool: CacheSignal
  version?: string
  libraries?: string[]
}

export type CacheOrigin = {
  path: string
  changed: number
  activity: 'open' | 'idle' | 'unknown'
} & (
  { kind: 'pyinstaller'; python: string; arch: string; binaries: number; libraries: string[] } |
  { kind: 'gradle-part'; version: string }
)

export interface CacheReferences {
  scanId: string
  references: CacheReference[]
  checked: number
  incomplete: boolean
  origins?: CacheOrigin[]
}
