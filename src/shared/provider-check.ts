export const GATEWAYS = ['auto', 'newapi', 'sub2api', 'codex2api', 'openrouter', 'deepseek', 'custom', 'disabled'] as const
export type Gateway = typeof GATEWAYS[number]

/** Custom GET paths are relative to the configured origin. No credentials or JS expressions. */
export interface UsageMapping {
  path: string
  remaining: string
  used?: string
  total?: string
  unit: string
}

export function validUsagePath(path: string) {
  return /^\/[\w.-]+(?:\/[\w.-]+)*\/?$/.test(path) && !path.split('/').some(part => part === '.' || part === '..')
}

export interface UsageMetric {
  scope: 'key' | 'account' | 'subscription' | 'window' | 'model' | 'custom' | 'budget'
  label: string
  unit: string
  total?: number
  used?: number
  remaining?: number
  resetsAt?: number
  unlimited?: boolean
}

export interface ProviderUsage {
  status: 'ok' | 'disabled' | 'unsupported' | 'error'
  gateway: Gateway
  checkedAt: number
  metrics: UsageMetric[]
  expiresAt?: number
  message?: string
  httpStatus?: number
  accountStatus?: number
}

export type CheckStatus = 'ok' | 'invalid_format' | 'invalid_key' | 'forbidden' | 'rate_limited'
  | 'insufficient_quota' | 'model_mismatch' | 'network_error' | 'service_error' | 'invalid_response'

export interface ProbeResult {
  ok: boolean
  status: CheckStatus
  httpStatus: number
  latencyMs: number
  message: string
}

export interface ProviderHealthCheckResult extends ProbeResult {
  modelCount: number
  isLocalLoopback: boolean
}

export interface ModelProbe {
  kind: 'text' | 'image'
  model: string
}
