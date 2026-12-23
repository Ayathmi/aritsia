import { invokeNative, nativeTransfer, type NativeHttpResponse } from '../native-protocol'
import type { NetworkTrace } from '../network-trace'
import type { LocalJson } from '../local-images'
import { HttpRequestError } from '../pure-engine'

export function localJson(trace: NetworkTrace): LocalJson {
  return (url, signal, body) => nativeTransfer(signal, async requestId => {
    const input = {
      url, requestId, method: body ? 'POST' : 'GET',
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    }
    const response = await trace.send(input, () => invokeNative<NativeHttpResponse>('http.request', input))
    if (!response.ok) {
      throw new HttpRequestError(response.status, `HTTP ${response.status}: ${(response.error || response.text).slice(0, 400)}`)
    }
    return JSON.parse(response.text)
  })
}
