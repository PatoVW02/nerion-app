import type { Caution } from './storage-guide'

export const OPENAI_MODEL = 'gpt-6.2-sol'
export const MAX_ANALYSIS_FILES = 5
export const EXCERPT_BYTES = 2048
export type AnalysisMode = 'cloud' | 'ollama'

export interface Excerpt {
  name: string
  text: string
  truncated: boolean
}

export interface AnalysisRequest {
  path: string
  isDir: boolean
  sizeKB: number
  scanComplete: boolean
  mode: AnalysisMode
  caution?: Caution
}

export type Explanation = { purpose: string; impact: string; check: string }
export type AnalysisResult = { ok: true; model: string; explanation: Explanation; contextFiles: string[] } | { ok: false; error: string }


// Keep the model highlighted in Settings consistent with the analysis request.
export function localModelName(installed: { name: string }[], preferred: string | null) {
  const choices = preferred ? [preferred] : ['qwen3.5', 'qwen3', 'gemma3', 'llama3.2', 'llama3.1', 'llama3', 'mistral', 'gemma2']
  for (const family of choices) {
    const found = installed.find(m => m.name === family || m.name.startsWith(family + ':'))
    if (found) return found.name
  }
  return preferred ? null : installed[0]?.name ?? null
}
