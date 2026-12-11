import { useEffect, useRef } from 'react'

type BackHandler = () => boolean | void

interface Entry {
  id: number
  handler: BackHandler
}

let nextId = 1
const stack: Entry[] = []

/**
 * Push a LIFO Android hardware/gesture back handler.
 * Returning `false` from a handler indicates it did not consume the back event.
 */
export function registerBackHandler(handler: BackHandler, fallback = false): () => void {
  const id = nextId++
  const entry = { id, handler }
  if (fallback) stack.unshift(entry)
  else stack.push(entry)
  return () => {
    const idx = stack.findIndex((e) => e.id === id)
    if (idx >= 0) stack.splice(idx, 1)
  }
}

/**
 * Invoked from Android MainActivity (`window.__aritsiaHandleAndroidBack()`).
 * Returns `true` if a UI layer/modal/view handled the back press, or `false` if already at root.
 */
export function dispatchAndroidBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    const res = stack[i].handler()
    if (res !== false) {
      return true
    }
  }
  return false
}

export function useAndroidBackHandler(active: boolean, handler: BackHandler): void {
  const ref = useRef(handler)
  ref.current = handler

  useEffect(() => {
    if (!active) return
    return registerBackHandler(() => ref.current())
  }, [active])
}
