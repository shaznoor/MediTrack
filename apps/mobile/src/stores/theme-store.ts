import { create } from 'zustand';

import type { ThemePreference } from '@meditrack/types';

/** UI-only state (ARCHITECTURE §4). Persistence lands with settings in Phase 2. */
interface ThemeState {
  preference: ThemePreference;
  setPreference: (p: ThemePreference) => void;
}

export const useThemeStore = create<ThemeState>((set) => ({
  preference: 'system',
  setPreference: (preference) => set({ preference }),
}));
