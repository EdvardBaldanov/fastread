import uiPreset from '@config-studio/ui/tailwind-preset';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  presets: [uiPreset],
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
    './node_modules/@config-studio/ui/dist/**/*.{js,mjs}',
  ],
  theme: {
    extend: {
      fontFamily: {
        'reader-serif': ['Georgia', '"Times New Roman"', 'Cambria', 'serif'],
        'reader-sans': ['system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
        'reader-mono': ['"JetBrains Mono"', '"Roboto Mono"', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};
