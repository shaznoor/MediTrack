/// <reference types="jest" />
/** The theme is kept on this phone, read before the first screen, and handed to the phone's own controls. */
const mockStored = new Map<string, string>();
let mockFailWrites = false;
jest.mock('expo-sqlite/kv-store', () => ({
  Storage: {
    getItemSync: (k: string) => mockStored.get(k) ?? null,
    setItemSync: (k: string, v: string) => {
      if (mockFailWrites) throw new Error('disk full');
      mockStored.set(k, v);
    },
  },
}));
// React Native reads Appearance lazily, from whichever module copy is loaded: mock it for all of them.
const mockSetScheme = jest.fn();
jest.mock('react-native/Libraries/Utilities/Appearance', () => ({
  ...jest.requireActual('react-native/Libraries/Utilities/Appearance'),
  setColorScheme: (s: string) => mockSetScheme(s),
}));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

type Store = typeof import('../stores/theme-store');
/** As after a restart: the store is created anew from what is kept. */
const restart = (): Store['useThemeStore'] => {
  let store!: Store['useThemeStore'];
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded anew to act as a restart
    store = (require('../stores/theme-store') as Store).useThemeStore;
  });
  return store;
};

beforeEach(() => {
  mockStored.clear();
  mockFailWrites = false;
  mockSetScheme.mockReset();
});

test('starts as System when nothing was chosen', () => {
  expect(restart().getState().preference).toBe('system');
  expect(mockSetScheme).toHaveBeenLastCalledWith('unspecified');
});

test.each(['light', 'dark', 'system'] as const)('%s is kept after a restart', (choice) => {
  restart().getState().setPreference(choice);
  expect(mockStored.get('meditrack.theme')).toBe(choice);
  mockSetScheme.mockClear();
  expect(restart().getState().preference).toBe(choice);
  // Applied before anything is drawn.
  expect(mockSetScheme).toHaveBeenCalledWith(choice === 'system' ? 'unspecified' : choice);
});

test('something unknown in storage is read as System', () => {
  mockStored.set('meditrack.theme', 'sepia');
  expect(restart().getState().preference).toBe('system');
});

test('if it can’t be kept, the choice still applies until the app is closed', () => {
  mockFailWrites = true;
  const store = restart();
  store.getState().setPreference('dark');
  expect(store.getState().preference).toBe('dark');
  expect(mockSetScheme).toHaveBeenLastCalledWith('dark');
  expect(restart().getState().preference).toBe('system');
});
