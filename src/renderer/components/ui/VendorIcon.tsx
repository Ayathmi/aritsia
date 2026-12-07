import React, { useEffect, useState } from 'react'
import { Sparkles, Image as ImageIcon } from 'lucide-react'
import { detectModelVendor, isImageModelId, type ModelVendor } from '@shared/models'

interface VendorIconProps {
  modelId: string
  className?: string
  isImage?: boolean
}

const resolvedUrlCache = new Map<ModelVendor, string | null>()
const pendingLoads = new Map<ModelVendor, Promise<string | null>>()

function loadVendorLogoUrl(vendor: ModelVendor): Promise<string | null> {
  if (vendor === 'unknown') return Promise.resolve(null)
  if (resolvedUrlCache.has(vendor)) {
    return Promise.resolve(resolvedUrlCache.get(vendor) ?? null)
  }
  const existing = pendingLoads.get(vendor)
  if (existing) return existing

  const promise = window.aritsia.logo
    .getVendorUrl(vendor)
    .then((localPath) => {
      const url = localPath ? window.aritsia.toFileUrl(localPath) : null
      resolvedUrlCache.set(vendor, url)
      pendingLoads.delete(vendor)
      return url
    })
    .catch(() => {
      resolvedUrlCache.set(vendor, null)
      pendingLoads.delete(vendor)
      return null
    })

  pendingLoads.set(vendor, promise)
  return promise
}

/**
 * Displays official vendor logos fetched from public channels (LobeHub static icons) and cached locally.
 * Copyright of all vendor trademarks and logos belongs to their respective model providers; used here strictly for identification.
 */
export const VendorIcon: React.FC<VendorIconProps> = ({
  modelId,
  className = 'w-3.5 h-3.5',
  isImage
}) => {
  const imageMode = isImage ?? isImageModelId(modelId)
  const vendor: ModelVendor = detectModelVendor(modelId)

  const [logoUrl, setLogoUrl] = useState<string | null>(() =>
    vendor !== 'unknown' ? resolvedUrlCache.get(vendor) ?? null : null
  )
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
    if (vendor === 'unknown') {
      setLogoUrl(null)
      return
    }
    const cached = resolvedUrlCache.get(vendor)
    if (cached !== undefined) {
      setLogoUrl(cached)
      return
    }
    let alive = true
    void loadVendorLogoUrl(vendor).then((url) => {
      if (alive) setLogoUrl(url)
    })
    return () => {
      alive = false
    }
  }, [vendor])

  if (logoUrl && !imgFailed) {
    return (
      <img
        src={logoUrl}
        alt={vendor}
        onError={() => setImgFailed(true)}
        className={`${className} shrink-0 object-contain rounded-[3px]`}
      />
    )
  }

  if (imageMode) {
    return <ImageIcon className={`${className} text-ag-accent shrink-0`} />
  }
  return <Sparkles className={`${className} text-ag-secondary shrink-0`} />
}
