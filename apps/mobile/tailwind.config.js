/**
 * NativeWind / Tailwind config.
 * Colour hexes mirror packages/ui-tokens (light theme) — keep in sync there.
 * Tailwind here is v3 (NativeWind v4 requirement); the web app uses Tailwind v4.
 */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './src/**/*.{ts,tsx}'],
  presets: [require('nativewind/preset')],
  darkMode: 'media',
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#effaf8',
          100: '#d7f2ec',
          500: '#2e9689',
          600: '#227a70',
          700: '#1c625b',
        },
        accent: { 500: '#2f7de1', 600: '#2567bd' },
        success: { 500: '#34a853', 600: '#288a43' },
        slate: {
          50: '#f7f9fb',
          100: '#eef2f6',
          200: '#dfe7ee',
          600: '#556b7f',
          700: '#435766',
          900: '#16242f',
        },
      },
      borderRadius: {
        card: '16px',
        sheet: '24px',
      },
    },
  },
  plugins: [],
};
