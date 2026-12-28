import { CLOUD_AI_ENDPOINT } from './ai-config'
import { OPENAI_MODEL } from '../shared/analysis'
import { AnalysisInputError } from './analysis-files'

type Fetcher = (url: string, init: RequestInit) => Promise<Response>
export interface CloudAuthorization { licenseKey: string; instanceId: string }

export async function checkCloudService(fetcher: Fetcher, signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetcher(CLOUD_AI_ENDPOINT, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000),
    })
    if (!response.ok) return false
    const status = await response.json()
    return status?.available === true && status.model === OPENAI_MODEL && status.protocol === 1
  } catch { return false }
}

export async function requestCloudAnalysis(
  fetcher: Fetcher, auth: CloudAuthorization, input: string, signal: AbortSignal,
): Promise<unknown> {
  if (!auth?.licenseKey || !auth.instanceId)
    throw new AnalysisInputError('Activate your Nerion Premium license to use Cloud AI.')
  if (!await checkCloudService(fetcher, signal))
    throw new AnalysisInputError('Nerion Cloud AI is temporarily unavailable. Try again later or select local Ollama.')
  signal.throwIfAborted()
  const response = await fetcher(CLOUD_AI_ENDPOINT, {
    method: 'POST', signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${auth.licenseKey}`,
      'X-Nerion-License-Instance': auth.instanceId,
    },
    body: input,
  })
  // Avoid displaying proxy HTML or provider errors that could contain sensitive data.
  if (response.status === 401 || response.status === 403)
    throw new AnalysisInputError('Nerion could not verify this device. Check your Premium license in Settings.')
  if (response.status === 429)
    throw new AnalysisInputError('Cloud AI has reached a usage limit. Try again in a few minutes.')
  if (response.status === 400 || response.status === 413)
    throw new AnalysisInputError('Cloud AI couldn’t read the file details. Try again or use Ollama.')
  if (!response.ok)
    throw new AnalysisInputError('Nerion Cloud AI is temporarily unavailable. Try again later or select local Ollama.')
  const data = await response.json()
  return data?.model === OPENAI_MODEL ? JSON.stringify(data.explanation) : undefined
}
