import type { NetworkRecorder } from '@shared/request-audit'
import { NetworkTrace } from '../core/network-trace'
import fs from 'fs'
import path from 'path'
import { VENDOR_LOGO_SLUGS, type ModelVendor } from '@shared/models'

const inFlight = new Map<string, Promise<string | null>>()

/**
 * Fetches official model vendor PNG logos from public LobeHub CDN and caches them locally
 * under <cacheDir>/vendor-logos/. Logos remain copyright of their respective vendors and are
 * used solely for model identification.
 */
export async function fetchVendorLogoPath(
  vendor: ModelVendor,
  cacheDir: string,
  audit?: NetworkRecorder
): Promise<string | null> {
  if (vendor === 'unknown') return null
  const slug = VENDOR_LOGO_SLUGS[vendor]
  if (!slug) return null

  const logosDir = path.join(cacheDir, 'vendor-logos')
  const cachedFile = path.join(logosDir, `${vendor}.png`)
  if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 100) {
    return cachedFile
  }

  const existing = inFlight.get(vendor)
  if (existing) return existing

  const task = (async () => {
    const urls = [
      `https://unpkg.com/@lobehub/icons-static-png@latest/dark/${slug}.png`,
      `https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/${slug}.png`
    ]
    const trace = new NetworkTrace(audit, { kind: 'download', providerName: vendor, model: '' })
    for (const url of urls) {
      try {
        const res = await trace.run(() => trace.fetch(url, { signal: AbortSignal.timeout(8_000) }))
        if (!res.ok) continue
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length < 100) continue
        fs.mkdirSync(logosDir, { recursive: true })
        fs.writeFileSync(cachedFile, buf)
        return cachedFile
      } catch {
        // Try fallback CDN
      }
    }
    return null
  })().finally(() => {
    inFlight.delete(vendor)
  })

  inFlight.set(vendor, task)
  return task
}
