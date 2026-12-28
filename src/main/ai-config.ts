import type { AnalysisMode } from '../shared/analysis'

// License credentials must only ever be sent to this exact service.
export const CLOUD_AI_ENDPOINT = 'https://nerionapp.com/api/ai/analyze'

export function normalizeAiMode(mode: unknown): AnalysisMode {
  return mode === 'cloud' ? 'cloud' : 'ollama'
}
