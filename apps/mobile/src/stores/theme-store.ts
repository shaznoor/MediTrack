import { Appearance, Platform } from 'react-native';
import { create } from 'zustand';

import type { ThemePreference } from '@meditrack/types';

import { logger } from '../lib/logger';

/**
 * The theme belongs to this phone, not to an account: it is the same for
 * anyone signed in here, is never synced, and holds nothing sensitive. It is
 * read synchronously before the first screen is drawn, so the app never starts
 * in the wrong colours.
 */
const KEY = 'meditrack.theme';
const CHOICES: readonly ThemePreference[] = ['system', 'light', 'dark'];

interface DeviceStore {
  getItemSync(key: string): string | null;
  setItemSync(key: string, value: string): void;
}

function deviceStore(): DeviceStore | null {
  try {
    if (Platform.OS === 'web') {
      const ls = typeof window === 'undefined' ? undefined : window.localStorage;
      return ls ? { getItemSync: (k) => ls.getItem(k), setItemSync: (k, v) => ls.setItem(k, v) } : null;
    }
    // A small key-value file of its own, apart from every account's database.
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded lazily so a missing native module can't stop the app
    return (require('expo-sqlite/kv-store') as { Storage: DeviceStore }).Storage;
  } catch {
    return null;
  }
}

function load(): ThemePreference {
  try {
    const saved = deviceStore()?.getItemSync(KEY);
    return CHOICES.includes(saved as ThemePreference) ? (saved as ThemePreference) : 'system';
  } catch {
    logger.warn('theme not read');
    return 'system';
  }
}

/**
 * Tells the phone too, so its own parts of the app (keyboard, pickers, system
 * dialogs) match. 'system' hands the choice back to the phone.
 */
function applyToPhone(preference: ThemePreference) {
  try {
    Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference);
  } catch {
    // Older platforms without an override keep the phone's own look.
  }
}

interface ThemeState {
  preference: ThemePreference;
  setPreference: (p: ThemePreference) => void;
}

const initial = load();
applyToPhone(initial);

export const useThemeStore = create<ThemeState>((set) => ({
  preference: initial,
  setPreference: (preference) => {
    // Shown at once; if it can't be kept, it lasts until the app is closed.
    applyToPhone(preference);
    set({ preference });
    try {
      deviceStore()?.setItemSync(KEY, preference);
    } catch {
      logger.warn('theme not saved');
    }
  },
}));
