import React from 'react'
import ReactDOM from 'react-dom/client'
import { installAndroidBridgeIfNeeded } from '@core/android-bridge'
import './styles/fonts.css'
import './styles/globals.css'
import './styles/light-theme.css'
import { App } from './App'

installAndroidBridgeIfNeeded()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
