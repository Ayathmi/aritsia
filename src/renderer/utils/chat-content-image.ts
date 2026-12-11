import { toPng } from 'html-to-image'

const MAX_PIXELS = 16_000_000

export async function captureChatImagePng(source: string): Promise<string> {
  const response = await fetch(source)
  if (!response.ok) throw new Error('Unable to load image')
  const objectUrl = URL.createObjectURL(await response.blob())
  try {
    const image = new Image()
    image.src = objectUrl
    await image.decode()
    const width = image.naturalWidth
    const height = image.naturalHeight
    const scale = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.floor(width * scale))
    canvas.height = Math.max(1, Math.floor(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function captureChatContentPng(element: HTMLElement): Promise<string> {
  if (element instanceof HTMLImageElement) return captureChatImagePng(element.currentSrc || element.src)
  const bounds = element.getBoundingClientRect()
  const contentWidth = Math.ceil(Math.max(bounds.width, element.scrollWidth, element.querySelector('pre')?.scrollWidth ?? 0))
  const contentHeight = Math.ceil(Math.max(bounds.height, element.scrollHeight))
  if (!contentWidth || !contentHeight) throw new Error('Content cannot be captured')
  const backgroundColor = getComputedStyle(document.body).backgroundColor
  await document.fonts.ready
  return toPng(element, {
    width: contentWidth + 20,
    height: contentHeight + 20,
    pixelRatio: Math.min(2, 8192 / Math.max(contentWidth + 20, contentHeight + 20), Math.sqrt(MAX_PIXELS / ((contentWidth + 20) * (contentHeight + 20)))),
    backgroundColor,
    preferredFontFormat: 'woff2',
    style: { display: 'block', margin: '0', padding: '10px', boxSizing: 'border-box', maxWidth: 'none' },
    filter: (node) => !(node instanceof Element && node.matches('.ag-rich-actions, .ag-code-copy'))
  })
}

export async function copyChatImage(dataUrl: string): Promise<void> {
  if (window.aritsia.art.copyImageDataUrl) {
    await window.aritsia.art.copyImageDataUrl({ dataUrl })
    return
  }
  const blob = await (await fetch(dataUrl)).blob()
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}
