import type { AritsiaBridge } from '@shared/bridge-types'

declare global {
  interface Window {
    aritsia: AritsiaBridge
  }
}

export {}
