/**
 * @meditrack/ui-tokens — MediTrack design tokens (Phase 1).
 *
 * Single source of truth for colour, typography, spacing, radius, shadows.
 * Consumed by:
 *  - mobile via NativeWind (tailwind.config maps to these values) and, if the
 *    NativeWind spike fails, via StyleSheet (documented fallback);
 *  - web via Tailwind CSS config referencing the same hex values.
 *
 * Direction: modern minimal healthcare — clean whites, soft teal/blue
 * accents, subtle green highlights, rounded cards, accessible contrast
 * (text colours ≥ 4.5:1 on their surfaces in both themes).
 */

export const palette = {
  // Brand: soft teal/blue
  teal50: '#effaf8',
  teal100: '#d7f2ec',
  teal200: '#b2e4d8',
  teal300: '#80cfc0',
  teal400: '#4bb3a5',
  teal500: '#2e9689',
  teal600: '#227a70',
  teal700: '#1c625b',
  teal800: '#184f4a',
  teal900: '#15423e',
  // Blue accent
  blue500: '#2f7de1',
  blue600: '#2567bd',
  blue50: '#eef5fd',
  // Green highlight (success / taken)
  green500: '#34a853',
  green600: '#288a43',
  green50: '#ecf7ee',
  green100: '#d8efdd',
  // Neutrals (slightly blue-grey, healthcare-clean)
  slate50: '#f7f9fb',
  slate100: '#eef2f6',
  slate200: '#dfe7ee',
  slate300: '#c3d0dc',
  slate400: '#9db0c0',
  slate500: '#72879a',
  slate600: '#556b7f',
  slate700: '#435766',
  slate800: '#2b3d4b',
  slate900: '#16242f',
  // Semantic
  amber500: '#d9930d',
  amber50: '#fdf3e3',
  red500: '#d64545',
  red600: '#b93535',
  red50: '#fdeeee',
  white: '#ffffff',
  black: '#000000',
} as const;

export type Palette = typeof palette;

export interface ColorTokens {
  background: string;
  surface: string;
  surfaceMuted: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textOnBrand: string;
  brand: string;
  brandPressed: string;
  brandSoft: string;
  accent: string;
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
  surface: palette.white,
  surfaceMuted: palette.slate50,
  border: palette.slate200,
  textPrimary: palette.slate900,
  textSecondary: palette.slate600,
  textOnBrand: palette.white,
  brand: palette.teal600,
  brandPressed: palette.teal700,
  brandSoft: palette.teal50,
  accent: palette.blue600,
  success: palette.green600,
  successSoft: palette.green50,
  warning: palette.amber500,
  warningSoft: palette.amber50,
  danger: palette.red600,
  dangerSoft: palette.red50,
  overlay: 'rgba(22, 36, 47, 0.45)',
};

export const darkColors: ColorTokens = {
  background: palette.slate900,
  surface: '#1e3342',
  surfaceMuted: '#243b4d',
  border: '#33506a',
  textPrimary: '#f2f6f9',
  textSecondary: '#b8c7d4',
  textOnBrand: palette.white,
  brand: palette.teal400,
  brandPressed: palette.teal300,
  brandSoft: '#173c39',
  accent: '#7db4f2',
  success: '#6fce8b',
  successSoft: '#173d24',
  warning: '#f2b84b',
  warningSoft: '#453310',
  danger: '#f28b8b',
  dangerSoft: '#4a2020',
  overlay: 'rgba(0, 0, 0, 0.6)',
};

export type ColorScheme = 'light' | 'dark';
export const colors: Record<ColorScheme, ColorTokens> = { light: lightColors, dark: darkColors };

/** System font stack — no webfont download in Phase 1 (keeps offline-first + bundle lean). */
export const typography = {
  fontFamily: {
    sans: undefined, // platform default
  },
  fontSize: {
    xs: 12,
    sm: 14,
    base: 16,
    lg: 18,
    xl: 20,
    '2xl': 24,
    '3xl': 30,
  },
  lineHeight: {
    xs: 16,
    sm: 20,
    base: 24,
    lg: 28,
    xl: 28,
    '2xl': 32,
    '3xl': 36,
  },
  fontWeight: {
    regular: '400',
    medium: '500',
    semibold: '600',
    bold: '700',
  },
} as const;

/** Text styles (mobile StyleSheet-shaped; web maps via Tailwind classes). */
export const textStyles = {
  display: {
    fontSize: typography.fontSize['3xl'],
    lineHeight: typography.lineHeight['3xl'],
    fontWeight: typography.fontWeight.bold,
  },
  title: {
    fontSize: typography.fontSize['2xl'],
    lineHeight: typography.lineHeight['2xl'],
    fontWeight: typography.fontWeight.bold,
  },
  heading: {
    fontSize: typography.fontSize.xl,
    lineHeight: typography.lineHeight.xl,
    fontWeight: typography.fontWeight.semibold,
  },
  body: {
    fontSize: typography.fontSize.base,
    lineHeight: typography.lineHeight.base,
    fontWeight: typography.fontWeight.regular,
  },
  bodyMedium: {
    fontSize: typography.fontSize.base,
    lineHeight: typography.lineHeight.base,
    fontWeight: typography.fontWeight.medium,
  },
  caption: {
    fontSize: typography.fontSize.sm,
    lineHeight: typography.lineHeight.sm,
    fontWeight: typography.fontWeight.regular,
  },
  label: {
    fontSize: typography.fontSize.sm,
    lineHeight: typography.lineHeight.sm,
    fontWeight: typography.fontWeight.medium,
  },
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

/** React Native shadow props; web uses `webShadow` box-shadow strings. */
export const shadows = {
  none: {
    shadowColor: palette.black,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
    webShadow: 'none',
  },
  sm: {
    shadowColor: palette.slate900,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
    webShadow: '0 1px 4px rgba(22, 36, 47, 0.06)',
  },
  md: {
    shadowColor: palette.slate900,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.07,
    shadowRadius: 12,
    elevation: 3,
    webShadow: '0 4px 12px rgba(22, 36, 47, 0.08)',
  },
  lg: {
    shadowColor: palette.slate900,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.1,
    shadowRadius: 24,
    elevation: 6,
    webShadow: '0 8px 24px rgba(22, 36, 47, 0.12)',
  },
} as const;
