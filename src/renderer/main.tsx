import React from 'react'
import ReactDOM from 'react-dom/client'
import { installAndroidBridgeIfNeeded } from '@core/android-bridge'
import './styles/fonts.css'
import './styles/globals.css'
import './styles/light-theme.css'
import './styles/material.css'
import './styles/menus.css'
import './styles/workbench.css'
import { App } from './App'

installAndroidBridgeIfNeeded()

if (window.aritsia?.platform !== 'android') {
  type Capture = typeof import('@core/pdf-screenshots').capturePdfScreenshots
  const host = window as Window & { __aritsiaCapturePdf?: Capture }
  host.__aritsiaCapturePdf = async (...args) => {
    const { capturePdfScreenshots } = await import('@core/pdf-screenshots')
    return capturePdfScreenshots(...args)
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
