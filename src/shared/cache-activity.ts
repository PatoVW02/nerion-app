// Only these cache owners can be queried. The renderer never supplies app paths.
export const cacheApps = {
  'Google Chrome': { id: 'com.google.Chrome', names: ['Google Chrome'] },
  'Visual Studio Code': { id: 'com.microsoft.VSCode', names: ['Visual Studio Code'] },
  Codex: { id: 'com.openai.codex', names: ['ChatGPT', 'Codex'] },
  'Spark Desktop': { id: 'com.readdle.SparkDesktop', names: ['Spark Desktop'] },
  'pgAdmin 4': { id: 'org.pgadmin.pgadmin4', names: ['pgAdmin 4'] },
} as const

export type CacheApp = keyof typeof cacheApps
export interface CacheActivityRequest {
  apps: CacheApp[]
  derived: string[]
}
export interface AppActivity {
  running: boolean | null
  lastUsed: number | null // Unix seconds from local macOS metadata
}
export interface CacheActivity {
  apps: Partial<Record<CacheApp, AppActivity>>
  workspaces: { folder: string; path: string }[]
}
