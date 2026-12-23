import { Sparkles, Image as ImageIcon } from 'lucide-react'
import type { InputHTMLAttributes } from 'react'
import { isImageModelId } from '@shared/models'
import { detectModelVendor, VENDOR_BRANDS, type RelayVendor } from '@shared/model-vendors'

// Ship only the selected SVGs. Rendering a model list never contacts a third-party CDN.
const icons = import.meta.glob<string>('../../assets/vendor-icons/*.svg', {
  eager: true, import: 'default'
})
// These multicolor marks include black strokes that otherwise disappear on dark panels.
const mixedInk = new Set(['amazon', 'cerebras', 'kimi', 'longcat', 'luma', 'poe', 'yi'])

export function VendorMark({ vendor, className = 'size-3.5' }: {
  vendor: keyof typeof VENDOR_BRANDS
  className?: string
}) {
  const [name, slug] = VENDOR_BRANDS[vendor]
  const tone = mixedInk.has(vendor) ? 'dark:invert dark:hue-rotate-180' : slug.endsWith('-color') ? '' : 'dark:invert'
  return (
    <img
      src={icons[`../../assets/vendor-icons/${slug}.svg`]}
      title={name}
      alt={name}
      className={`${className} shrink-0 object-contain ${tone}`}
    />
  )
}

export function VendorIcon({ modelId, relay, className = 'size-3.5', isImage }: {
  modelId: string
  relay?: RelayVendor
  className?: string
  isImage?: boolean
}) {
  const vendor = detectModelVendor(modelId)
  const Generic = (isImage ?? isImageModelId(modelId)) ? ImageIcon : Sparkles
  const modelMark = vendor === 'unknown'
    ? <Generic className={`${className} shrink-0 text-ag-secondary`} aria-hidden />
    : <VendorMark vendor={vendor} className={className} />

  if (!relay || !Object.prototype.hasOwnProperty.call(VENDOR_BRANDS, relay)) return modelMark
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <VendorMark vendor={relay} className={className} />
      {modelMark}
    </span>
  )
}

export function ModelIdInput({ relay, isImage, value, className = '', ...props }: InputHTMLAttributes<HTMLInputElement> & {
  value: string
  relay?: RelayVendor
  isImage?: boolean
}) {
  return (
    <div className={`md-field ag-select ag-combo ${className}`}>
      {value.trim() && <VendorIcon modelId={value} relay={relay} isImage={isImage} />}
      <input {...props} value={value} />
    </div>
  )
}
