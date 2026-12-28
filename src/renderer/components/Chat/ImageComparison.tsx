import { ChevronsLeftRight } from 'lucide-react'
import type { TimelineItem } from '@shared/types'
import { isImageReference } from '../../store/request-context'

export function comparisonSourcePath(item: Pick<TimelineItem, 'imageParams' | 'attachments'>): string | undefined {
  const references = item.imageParams?.attachments ?? item.attachments
  const selected = references?.find((att) => att.selection || att.kind === 'selection')
  if (!selected) return references?.find(isImageReference)?.path

  // The desktop agent may replace path with a converted crop. For GIF frames
  // and PSD layers, path is the editable image, not the enclosing document.
  if (selected.kind === 'image' || selected.kind === 'selection') return selected.sourcePath || selected.path
  return selected.path
}

interface ImageComparisonProps {
  before: { path: string; label: string }
  after: { path: string; label: string }
  ariaLabel: string
  position: number
  onChange: (value: number) => void
  maxHeight: number
}

export function ImageComparison({ before, after, ariaLabel, position, onChange, maxHeight }: ImageComparisonProps) {
  const label = 'pointer-events-none absolute top-3 rounded-full bg-black/80 px-3 py-1 text-xs text-white'
  return (
    <div className="relative flex select-none items-center justify-center overflow-hidden rounded-2xl bg-checkerboard focus-within:ring-2 focus-within:ring-ag-accent">
      <img src={window.aritsia.toFileUrl(after.path)} alt={after.label} style={{ maxHeight }} className="w-auto object-contain" />
      <div
        className="pointer-events-none absolute inset-0 flex items-center justify-center"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      >
        <img src={window.aritsia.toFileUrl(before.path)} alt={before.label} className="max-h-full w-auto object-contain" />
      </div>
      <span aria-hidden className={`${label} left-3`}>{before.label}</span>
      <span aria-hidden className={`${label} right-3`}>{after.label}</span>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 flex w-0.5 -translate-x-1/2 items-center justify-center bg-[var(--md-primary)]"
        style={{ left: `${position}%` }}
      >
        <ChevronsLeftRight className="size-9 shrink-0 rounded-full bg-[var(--md-primary)] p-2 text-[var(--md-on-primary)] shadow-md" />
      </div>
      <input
        type="range"
        min={0}
        max={100}
        aria-label={ariaLabel}
        value={position}
        onChange={(event) => onChange(Number(event.target.value))}
        className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
      />
    </div>
  )
}
