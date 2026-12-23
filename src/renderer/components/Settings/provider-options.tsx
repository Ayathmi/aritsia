import type { Locale, ProviderConfig } from '@shared/types'
import { providerRelay } from '@shared/model-vendors'
import { VendorMark } from '../ui/VendorIcon'

export function providerOptions(providers: ProviderConfig[], locale: Locale, showCounts = false) {
  return providers.map((p, idx) => {
    const name = p.name || (locale === 'zh_CN' ? `未命名供应商 ${idx + 1}` : `Provider ${idx + 1}`)
    const relay = providerRelay(p)
    return {
      value: p.id,
      icon: relay && <VendorMark vendor={relay} />,
      label: showCounts ? `${name} (${p.models.filter((m) => m.enabled).length}/${p.models.length})` : name
    }
  })
}
