import type { AppSettings } from '@shared/types'
import { canFailoverTextTurn } from '../../core/text-turn'
import type { AritsiaBridge } from '@shared/bridge-types'
import type { StreamTextOutcome } from '../openai-service'

type TextRequest = Parameters<AritsiaBridge['openai']['sendText']>[0]

// Once a tool has run, changing providers could replay an external operation.
export async function runWithTextFailover(
  request: Pick<TextRequest, 'providerId' | 'model'>,
  routing: AppSettings['taskRouting'],
  attempt: (providerId: string | undefined, model: string) => Promise<StreamTextOutcome>
): Promise<StreamTextOutcome> {
  try {
    return await attempt(request.providerId, request.model)
  } catch (primaryError) {
    if (!canFailoverTextTurn(primaryError)) throw primaryError
    let lastError = primaryError
    const backups = Array.isArray(routing?.failoverTextList) ? [...routing.failoverTextList] : []
    if (routing?.failoverText?.model) backups.push(routing.failoverText)
    for (const backup of backups) {
      const model = backup.model?.trim()
      if (!model || (backup.providerId === request.providerId && model === request.model)) continue
      try {
        return await attempt(backup.providerId, model)
      } catch (error) {
        if (!canFailoverTextTurn(error)) throw error
        lastError = error
      }
    }
    throw lastError
  }
}
