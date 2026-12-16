/**
 * @meditrack/ui-tokens — MediTrack design tokens (Phase 1).
 *
 * Single source of truth for colour, typography, spacing, radius, shadows.
 * Consumed by mobile through `useTheme()` and StyleSheet. The web landing page
 * still has its own earlier teal palette (apps/web/src/app/globals.css).
 *
 * Direction: white pages, soft grey borderless cards, a rose accent, large
 * medicine icons, Poppins. Text colours are ≥ 4.5:1 on every surface they are
 * used on, in both themes; check any change against that.
 */

export const palette = {
  rose50: '#fdeef3',
  rose300: '#ff8fab',
  rose600: '#d42e5f',
  rose700: '#c9285a',
  ink900: '#16161d',
  ink800: '#23232d',
  ink700: '#343441',
  ink600: '#5a5b6d',
  ink300: '#b4b4c2',
  ink200: '#dcdce4',
  ink100: '#e4e4eb',
  ink50: '#f1f1f5',
  white: '#ffffff',
  black: '#000000',
} as const;

export type Palette = typeof palette;

export interface ColorTokens {
  /** Pages, and anything sitting on a card: icon tiles, text fields. */
  background: string;
  /** Cards. */
  surface: string;
  /** Quiet controls; visible on both pages and cards. */
  surfaceMuted: string;
  /** Dialogs, sheets and messages above the page. */
  elevated: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textOnBrand: string;
  /** Fills behind `textOnBrand`. */
  brand: string;
  /** Brand-coloured text and icons. */
  brandText: string;
  brandSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  overlay: string;
}

export const lightColors: ColorTokens = {
  background: palette.white,
  surface: palette.ink50,
  surfaceMuted: palette.ink100,
  elevated: palette.white,
  border: palette.ink200,
  textPrimary: palette.ink900,
  textSecondary: palette.ink600,
  textOnBrand: palette.white,
  brand: palette.rose600,
  brandText: palette.rose700,
  brandSoft: palette.rose50,
  success: '#1b6e3a',
  successSoft: '#e3f3e8',
  warning: '#8a4b00',
  warningSoft: '#fdf0dc',
  danger: '#b42318',
  dangerSoft: '#fdeceb',
  overlay: 'rgba(22, 22, 29, 0.45)',
};

export const darkColors: ColorTokens = {
  background: palette.ink900,
  surface: palette.ink800,
  surfaceMuted: palette.ink700,
  elevated: palette.ink800,
  border: '#3d3d4b',
  textPrimary: '#f5f5f8',
  textSecondary: palette.ink300,
  textOnBrand: palette.ink900,
  brand: palette.rose300,
  brandText: palette.rose300,
  brandSoft: '#43222e',
  success: '#7dd69a',
  successSoft: '#1c3a28',
  warning: '#f5c065',
  warningSoft: '#42320f',
  danger: '#ff9d94',
  dangerSoft: '#4a2220',
  overlay: 'rgba(0, 0, 0, 0.6)',
};

export type ColorScheme = 'light' | 'dark';
export const colors: Record<ColorScheme, ColorTokens> = { light: lightColors, dark: darkColors };

/** Icon and tint pairs that tell medicine types apart. Decorative: never the only cue. */
export type Tone = 'blue' | 'violet' | 'teal' | 'amber' | 'rose' | 'green' | 'slate';
export const tones: Record<ColorScheme, Record<Tone, { icon: string; soft: string }>> = {
  light: {
    blue: { icon: '#1d5fa8', soft: '#e6f1fb' },
    violet: { icon: '#5a4bbd', soft: '#eeedfe' },
    teal: { icon: '#0f6e56', soft: '#e1f5ee' },
    amber: { icon: '#8a4b00', soft: '#faeeda' },
    rose: { icon: '#a32c56', soft: '#fbeaf0' },
    green: { icon: '#3b6d11', soft: '#eaf3de' },
    slate: { icon: '#4a4b5c', soft: '#e9e9f0' },
  },
  dark: {
    blue: { icon: '#8fc2f5', soft: '#1b3148' },
    violet: { icon: '#b9b1f5', soft: '#2c2850' },
    teal: { icon: '#6fd3b0', soft: '#143a30' },
    amber: { icon: '#f5c065', soft: '#3f2f12' },
    rose: { icon: '#f7a3c0', soft: '#42222f' },
    green: { icon: '#a9d377', soft: '#273817' },
    slate: { icon: '#c3c3d0', soft: '#343441' },
  },
};

/**
 * Poppins, one file per weight. Weight comes from the family name: adding
 * `fontWeight` as well makes the phone fake a second, heavier weight.
 */
export const fonts = {
  regular: 'Poppins_400Regular',
  medium: 'Poppins_500Medium',
  semibold: 'Poppins_600SemiBold',
} as const;

/** Text styles. Poppins is tall: line heights below 1.4 clip it on Android. */
export const textStyles = {
  display: { fontSize: 28, lineHeight: 40, fontFamily: fonts.semibold },
  title: { fontSize: 22, lineHeight: 32, fontFamily: fonts.semibold },
  heading: { fontSize: 17, lineHeight: 26, fontFamily: fonts.semibold },
  body: { fontSize: 15, lineHeight: 24, fontFamily: fonts.regular },
  bodyMedium: { fontSize: 15, lineHeight: 24, fontFamily: fonts.medium },
  bodyStrong: { fontSize: 15, lineHeight: 24, fontFamily: fonts.semibold },
  caption: { fontSize: 13, lineHeight: 20, fontFamily: fonts.regular },
  label: { fontSize: 14, lineHeight: 20, fontFamily: fonts.medium },
} as const;

export const spacing = {
  none: 0,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
  '3xl': 32,
  '4xl': 40,
  '5xl': 48,
} as const;

export const radius = {
  none: 0,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
  full: 9999,
} as const;
