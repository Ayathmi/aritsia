import type { AritsiaBridge } from './index'

declare global {
  interface Window {
    aritsia: AritsiaBridge
  }
}

export {}
