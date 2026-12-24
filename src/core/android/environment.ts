import type { GeneratedImageItem, ImageInspectResult } from '@shared/types'
import { invokeNative, type NativeEnvInfo } from '../native-protocol'
import { CommandPool, pythonCommandResources } from '../command-pool'

export type GetEnv = () => Promise<NativeEnvInfo>

export function createEnvironmentReader(): GetEnv {
  let current: Promise<NativeEnvInfo> | undefined
  return () => current ??= invokeNative<NativeEnvInfo>('env.getInfo')
}

const pythonCommands = new CommandPool(2)

export const callPython = async <T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal
): Promise<T> => {
  const resp = await pythonCommands.run(
    pythonCommandResources(method, params),
    () => invokeNative<{ ok: boolean; result?: T; error?: string }>('python.call', { method, params }),
    signal
  )
  if (!resp.ok) {
    throw new Error(resp.error || `Python method '${method}' failed`)
  }
  return resp.result as T
}

export async function readImageDimensions(img: GeneratedImageItem, signal?: AbortSignal): Promise<void> {
  try {
    const meta = await callPython<ImageInspectResult>('inspect_image', {
      file_path: img.path
    }, signal)
    img.width = meta.width
    img.height = meta.height
  } catch {
    // optional
  }
}
