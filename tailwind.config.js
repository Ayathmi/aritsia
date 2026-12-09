/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: ['./src/renderer/index.html', './src/renderer/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"AritsiaSans"', '"Google Sans"', '"Noto Sans CJK SC"', 'system-ui', 'sans-serif'],
        mono: ['"Cascadia Code"', '"JetBrains Mono"', 'Consolas', 'monospace']
      },
      colors: {
        ag: {
          bg: 'rgb(var(--ag-bg-rgb) / <alpha-value>)',
          sidebar: 'rgb(var(--ag-sidebar-rgb) / <alpha-value>)',
          surface: 'rgb(var(--ag-surface-rgb) / <alpha-value>)',
          elevated: 'rgb(var(--ag-elevated-rgb) / <alpha-value>)',
          hover: 'rgb(var(--ag-hover-rgb) / <alpha-value>)',
          active: 'rgb(var(--ag-active-rgb) / <alpha-value>)',
          border: 'var(--ag-border)',
          borderStrong: 'var(--ag-border-strong)',
          text: 'rgb(var(--ag-text-rgb) / <alpha-value>)',
          secondary: 'rgb(var(--ag-secondary-rgb) / <alpha-value>)',
          muted: 'rgb(var(--ag-muted-rgb) / <alpha-value>)',
          accent: 'rgb(var(--ag-accent-rgb) / <alpha-value>)',
          accentStrong: 'rgb(var(--ag-accent-strong-rgb) / <alpha-value>)',
          success: 'rgb(var(--ag-success-rgb) / <alpha-value>)',
          danger: 'rgb(var(--ag-danger-rgb) / <alpha-value>)',
          warn: 'rgb(var(--ag-warn-rgb) / <alpha-value>)'
        }
      },
      boxShadow: {
        glow: 'var(--ag-shadow-glow)',
        panel: 'var(--ag-shadow-panel)',
        composer: 'var(--ag-shadow-composer)'
      }
    }
  },
  plugins: []
}
