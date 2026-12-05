import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        page: 'var(--bg-page)',
        surface: 'var(--bg-surface)',
        elevated: 'var(--bg-elevated)',
        line: 'var(--border-line)',
        primary: 'var(--text-primary)',
        quiet: 'var(--text-quiet)',
        'palette-lead': 'var(--palette-lead)',
        'palette-support': 'var(--palette-support)',
        'palette-pop': 'var(--palette-pop)',
        'state-critical': 'var(--state-critical)',
        'state-warning': 'var(--state-warning)',
        'state-good': 'var(--state-good)',
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)'],
        brand: ['var(--font-brand)'],
      },
      borderRadius: {
        control: '6px',
        panel: '10px',
      },
    },
  },
  plugins: [],
};

export default config;
