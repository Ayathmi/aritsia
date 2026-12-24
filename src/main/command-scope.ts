import { AsyncLocalStorage } from 'node:async_hooks'

// Capture the initiating tool's signal before its commands enter a shared queue.
export const commandScope = new AsyncLocalStorage<AbortSignal>()
