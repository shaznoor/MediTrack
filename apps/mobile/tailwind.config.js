/**
 * NativeWind / Tailwind config.
 * Layout classes only. Colours, type and radii come from packages/ui-tokens via `useTheme()`.
 * Tailwind here is v3 (NativeWind v4 requirement); the web app uses Tailwind v4.
 */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './src/**/*.{ts,tsx}'],
  presets: [require('nativewind/preset')],
  darkMode: 'media',
  plugins: [],
};
