import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const desktopFontsCss = resolve(__dirname, 'src/renderer/styles/fonts.css')
const androidFontsCss = resolve(__dirname, 'src/renderer/styles/fonts-android.css')

function androidLightweightFontsPlugin(): Plugin {
  return {
    name: 'aritsia-android-lightweight-fonts',
    enforce: 'pre',
    resolveId(source) {
      if (source === './styles/fonts.css' || source === './fonts.css' || source === desktopFontsCss) {
        return androidFontsCss
      }
      return null
    }
  }
}

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src/renderer'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@core': resolve(__dirname, 'src/core')
    }
  },
  plugins: [androidLightweightFontsPlugin(), react()],
  build: {
    outDir: resolve(__dirname, 'android/app/src/main/assets/web'),
    emptyOutDir: true,
    target: 'chrome83',
    sourcemap: false
  }
})
