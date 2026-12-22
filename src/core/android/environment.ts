import type { GeneratedImageItem, ImageInspectResult } from '@shared/types'
import { invokeNative, type NativeEnvInfo } from '../native-protocol'

export type GetEnv = () => Promise<NativeEnvInfo>

export function createEnvironmentReader(): GetEnv {
  let current: Promise<NativeEnvInfo> | undefined
  return () => current ??= invokeNative<NativeEnvInfo>('env.getInfo')
}

export const callPython = async <T = unknown>(
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> => {
  const resp = await invokeNative<{ ok: boolean; result?: T; error?: string }>('python.call', {
    method,
    params
  })
  if (!resp.ok) {
    throw new Error(resp.error || `Python method '${method}' failed`)
  }
  return resp.result as T
}

export async function readImageDimensions(img: GeneratedImageItem): Promise<void> {
  try {
    const meta = await callPython<ImageInspectResult>('inspect_image', {
      file_path: img.path
    })
    img.width = meta.width
    img.height = meta.height
  } catch {
    // optional
  }
}
