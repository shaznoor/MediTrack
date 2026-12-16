import { useColorScheme } from 'react-native';

import {
  colors,
  radius,
  spacing,
  textStyles,
  tones,
  type ColorTokens,
} from '@meditrack/ui-tokens';

import { useThemeStore } from '../stores/theme-store';

export interface Theme {
  scheme: 'light' | 'dark';
  colors: ColorTokens;
  spacing: typeof spacing;
  radius: typeof radius;
  tones: (typeof tones)['light'];
  text: typeof textStyles;
}

/** Resolves tokens for the active scheme (device `system` unless overridden). */
export function useTheme(): Theme {
  const system = useColorScheme();
  const preference = useThemeStore((s) => s.preference);
  const scheme = preference === 'system' ? (system === 'dark' ? 'dark' : 'light') : preference;
  return { scheme, colors: colors[scheme], tones: tones[scheme], spacing, radius, text: textStyles };
}
