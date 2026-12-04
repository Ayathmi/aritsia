/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"AritsiaSans"', '"Google Sans"', '"Noto Sans CJK SC"', 'system-ui', 'sans-serif'],
        mono: ['"Cascadia Code"', '"JetBrains Mono"', 'Consolas', 'monospace']
      },
      colors: {
        ag: {
          bg: '#09090b',
          sidebar: '#121215',
          surface: '#161619',
          elevated: '#1d1d21',
          hover: '#25252b',
          active: '#2c2c33',
          border: 'rgba(255, 255, 255, 0.08)',
          borderStrong: 'rgba(255, 255, 255, 0.13)',
          text: '#ededf0',
          secondary: '#9898a2',
          muted: '#63636c',
          accent: '#a8c7fa',
          accentStrong: '#7aa7f9',
          success: '#4ade80',
          danger: '#f87171',
          warn: '#fbbf24'
        }
      },
      boxShadow: {
        glow: '0 0 36px rgba(255, 255, 255, 0.12)',
        panel: '0 18px 50px rgba(0, 0, 0, 0.68)',
        composer: '0 6px 28px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.04)'
      }
    }
  },
  plugins: []
}
