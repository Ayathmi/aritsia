const encoder = new TextEncoder()
export const wireBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength
export const toolByteLimit = 64 * 1024

// Chat and Responses nest a JSON string in their wire request. Include the
// escaped quotes and backslashes when choosing the last complete record.
export function fittingPrefix<T>(size: number, page: (count: number) => T, limit: number) {
  if (size === 0) return page(0)
  let low = 1, high = size
  let result: T | undefined
  while (low <= high) {
    const count = high === size ? size : Math.floor((low + high) / 2)
    const candidate = page(count)
    if (wireBytes(JSON.stringify(candidate)) <= limit) {
      result = candidate
      low = count + 1
    } else high = count - 1
  }
  return result
}

export type ToolPage<K extends string> = Record<K, unknown[]> & { offset: number; totalMatched: number }

export function fitToolPage<K extends 'files' | 'images', T extends ToolPage<K>>(
  source: T, key: K, limit = toolByteLimit
) {
  const page = (count: number) => ({
    ...source, [key]: source[key].slice(0, count),
    next_offset: source.offset + count < source.totalMatched ? source.offset + count : undefined
  })
  // Keep at least one whole entry so even a very long path can be retrieved.
  return fittingPrefix(source[key].length, page, limit) ?? page(1)
}
