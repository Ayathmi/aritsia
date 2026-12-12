import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  resolve: {
    alias: {
      // Android supplies the CJK glyphs through its system fonts.
      './styles/fonts.css': resolve(__dirname, 'src/renderer/styles/fonts-latin.css'),
      '@renderer': resolve(__dirname, 'src/renderer'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@core': resolve(__dirname, 'src/core')
    }
  },
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'android/app/src/main/assets/web'),
    emptyOutDir: true,
    target: 'chrome83',
    sourcemap: false
  }
})
