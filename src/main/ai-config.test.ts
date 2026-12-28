import { describe, expect, it } from 'vitest'
import { CLOUD_AI_ENDPOINT, normalizeAiMode } from './ai-config'

describe('managed AI', () => {
  it('supports cloud without a personal key and honors a local selection', () => {
    expect(normalizeAiMode('cloud')).toBe('cloud')
    expect(normalizeAiMode('ollama')).toBe('ollama')
    expect(normalizeAiMode('unknown')).toBe('ollama')
    expect(CLOUD_AI_ENDPOINT).toBe('https://nerionapp.com/api/ai/analyze')
  })
})
