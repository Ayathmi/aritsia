import FastPriorityQueue from 'fastpriorityqueue'
import { gunzipSync } from 'fflate'

// Keep dictionaries in separate chunks so only the active model's table is inflated.
const tables = {
  o200k: () => import('./token-data/o200k.gz?url&inline'),
  cl100k: () => import('./token-data/cl100k.gz?url&inline'),
  claude: () => import('./token-data/claude.gz?url&inline'),
  gemma3: () => import('./token-data/gemma3.gz?url&inline'),
  gemma4: () => import('./token-data/gemma4.gz?url&inline'),
  deepseek: () => import('./token-data/deepseek.gz?url&inline'),
  glm: () => import('./token-data/glm.gz?url&inline'),
  qwen: () => import('./token-data/qwen.gz?url&inline')
}
export type Encoding = keyof typeof tables
export type Counter = (text: string) => number

export function encodingForModel(model: string): Encoding {
  const m = model.toLowerCase().split('/').at(-1)!.replace(/^ft:/, '').split(':')[0]
  if (/^gpt-(?:35|3\.5|4(?![o.]))|^text-embedding/.test(m)) return 'cl100k'
  if (/^claude/.test(m)) return 'claude'
  if (/^gem(?:ini|ma)[-_.]?(?:4|3\.[1-9])/.test(m)) return 'gemma4'
  if (/^gem(?:ini|ma)/.test(m)) return 'gemma3'
  if (/^deepseek/.test(m)) return 'deepseek'
  if (/^(?:chat)?glm/.test(m)) return 'glm'
  if (/^(?:qwen|qwq|qvq)/.test(m)) return 'qwen'
  return 'o200k'
}

const o200k = /[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]*[\p{Ll}\p{Lm}\p{Lo}\p{M}]+(?:'(?:[sStTmMdD]|[rR][eE]|[vV][eE]|[lL][lL]))?|[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]+[\p{Ll}\p{Lm}\p{Lo}\p{M}]*(?:'(?:[sStTmMdD]|[rR][eE]|[vV][eE]|[lL][lL]))?|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n/]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu
const cl100k = /'(?:[sdmt]|ll|ve|re)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s+$|\s*[\r\n]|\s+(?!\S)|\s/giu
const claude = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu
const qwen = /'(?:[sdmt]|ll|ve|re)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu
const glm = /'(?:[sdmt]|ll|ve|re)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu
const deepseek = /[!"#$%&'()*+,\-./:;<=>?@\[\\\]^_{}|~\x60][A-Za-z]+|[^\r\n\p{L}\p{P}\p{S}]?[\p{L}\p{M}]+| ?[\p{P}\p{S}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+|./gu
const utf8 = new TextEncoder()

function bytesAsString(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return s
}

interface Pair { start: number; middle: number; end: number; rank: number }

// Count BPE tokens directly. The heap gives leftmost priority for equal ranks.
// Linked offsets avoid quadratic scans on long Chinese passages and minified code.
function countPiece(piece: string, ranks: Map<string, number>, unicode: boolean): number {
  if (!piece) return 0
  if (!unicode && piece.length === 1) return 1
  const length = piece.length
  const prev = new Int32Array(length + 1)
  const next = new Int32Array(length + 1)
  const queue = new FastPriorityQueue<Pair>((a, b) => a.rank === b.rank ? a.start < b.start : a.rank < b.rank)
  const enqueue = (start: number) => {
    const middle = next[start]
    if (middle === length) return
    const end = next[middle]
    const rank = ranks.get(piece.slice(start, end))
    if (rank === undefined) return
    const split = rank % 65536
    if (!split || middle - start === split) queue.add({ start, middle, end, rank })
  }
  let count = 0
  for (let i = 0; i < length; i = next[i]) {
    const end = i + (unicode && piece.codePointAt(i)! > 0xffff ? 2 : 1)
    prev[end] = i
    next[i] = end
    count += unicode && !ranks.has(piece.slice(i, end)) ? utf8.encode(piece.slice(i, end)).length : 1
    if (i) enqueue(prev[i])
  }
  while (!queue.isEmpty()) {
    const { start, middle, end } = queue.poll()!
    if (next[start] !== middle || next[middle] !== end) continue
    next[middle] = -1
    next[start] = end
    prev[end] = start
    count--
    if (start) enqueue(prev[start])
    enqueue(start)
  }
  return count
}

function loadTable(url: string, family: Encoding): Counter {
  const unicode = family === 'gemma3' || family === 'gemma4'
  const packed = atob(url.slice(url.indexOf(',') + 1))
  const input = new Uint8Array(packed.length)
  for (let i = 0; i < packed.length; i++) input[i] = packed.charCodeAt(i)
  const data = gunzipSync(input)
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const ranks = new Map<string, number>()
  for (let i = 2 + view.getUint16(0, true); i < data.length;) {
    const size = view.getUint16(i, true)
    const split = view.getUint16(i + 2, true)
    const bytes = data.subarray(i + 4, i + 4 + size)
    ranks.set(unicode ? decoder.decode(bytes) : bytesAsString(bytes), ranks.size * 65536 + split)
    i += size + 4
  }
  return (text) => {
    let total = 0
    const cache = new Map<string, number>()
    const addPiece = (s: string) => {
      const prior = cache.get(s)
      if (prior !== undefined) { total += prior; return }
      const bytes = unicode || /^[\x00-\x7f]*$/.test(s) ? s : bytesAsString(utf8.encode(s))
      const n = countPiece(bytes, ranks, unicode)
      total += n
      if (cache.size < 4096 && s.length < 128) cache.set(s, n)
    }
    // Bound peak memory for a single unbroken run. Don't split UTF-16 pairs.
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + 8192)
      if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--
      const part = text.slice(start, end)
      start = end
      if (unicode) {
        const normalized = part.replace(/ /g, '▁')
        if (family === 'gemma4') addPiece(normalized)
        else {
          for (const [piece] of normalized.matchAll(/\n{1,31}|\t{1,31}|▁{2,31}|(?:(?!▁▁)[^\n\t])+/gu)) {
            if (/^[\n\t]|^▁▁/.test(piece)) total++
            else addPiece(piece)
          }
        }
      } else if (family === 'deepseek') {
        for (const s of part.split(/(\p{N}{1,3}|[一-龥぀-ゟ゠-ヿ]+)/u)) {
          if (/^\p{N}/u.test(s)) addPiece(s)
          else for (const [piece] of s.matchAll(deepseek)) addPiece(piece)
        }
      } else {
        const normalized = family === 'claude' ? part.normalize('NFKC') : family === 'qwen' ? part.normalize('NFC') : part
        for (const [piece] of normalized.matchAll(({ o200k, cl100k, glm, claude, qwen })[family])) addPiece(piece)
      }
    }
    return total
  }
}

// All counters are pure. Parallel requests retain their own table, even if another
// model is selected while a turn is running. Do not cache user text between calls.
let active: { family: Encoding; counter: Promise<Counter> } | undefined
export function loadTokenCounter(model: string) {
  const family = encodingForModel(model)
  if (active?.family !== family) {
    active = { family, counter: tables[family]().then((mod) => loadTable(mod.default, family)) }
  }
  return active.counter
}
