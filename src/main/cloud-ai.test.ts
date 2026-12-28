import { describe, it, vi, expect } from 'vitest'
import { checkCloudService, requestCloudAnalysis } from './cloud-ai'
import { OPENAI_MODEL } from '../shared/analysis'
import { CLOUD_AI_ENDPOINT } from './ai-config'

const auth = { licenseKey: 'fake-license', instanceId: 'fake-device' }
const signal = new AbortController().signal
describe('cloud transport', () => {
  it('checks version and availability without sending any credentials or item details', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ available: true, protocol: 1, model: OPENAI_MODEL }))
    expect(await checkCloudService(fetcher)).toBe(true)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe(CLOUD_AI_ENDPOINT)
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' })
    expect(init.body).toBeUndefined()
    expect(init.headers).toBeUndefined()
  })

  it.each([new Response('html'), Response.json({ available: true }), new Response(null, { status: 404 })])(
    'treats a missing or incompatible service as unavailable', async response => {
      expect(await checkCloudService(async () => response)).toBe(false)
    })

  it('withholds credentials and evidence from absent or incompatible services', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(requestCloudAnalysis(fetcher, auth, 'private evidence', signal)).rejects.toThrow(/unavailable/)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][1].method).toBe('GET')
    expect(JSON.stringify(fetcher.mock.calls)).not.toMatch(/fake-license|fake-device|private evidence/)
  })

  it('requires credentials before sending anything', async () => {
    const fetcher = vi.fn()
    await expect(requestCloudAnalysis(fetcher, { ...auth, instanceId: '' }, '{}', signal)).rejects.toThrow(/Premium/)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([[401, 'Premium'], [403, 'Premium'], [429, 'limit'], [503, 'temporarily unavailable'], [413, 'file details']] as const)(
    'handles HTTP %i without disclosing server messages', async (status, message) => {
      const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ available: true, protocol: 1, model: OPENAI_MODEL }))
        .mockResolvedValueOnce(new Response('secret server details', { status }))
      const result = requestCloudAnalysis(fetcher, auth, '{}', signal)
      await expect(result).rejects.toThrow(message)
      await expect(result).rejects.not.toThrow(/secret|API key/)
    })
})
