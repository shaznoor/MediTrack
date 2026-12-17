// Expo SDK 58 recommended lint setup.
const expoConfig = require('eslint-config-expo/flat');
const base = require('@meditrack/config/eslint/base.js');

module.exports = [
  ...base,
  ...expoConfig,
  {
    ignores: ['dist/**', '.expo/**', 'expo-env.d.ts'],
  },
  {
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // One connection and one queue per account file: docs/PHASE_6_GATE2_DESIGN.md §4.1.
    files: ['app/**', 'src/**'],
    ignores: ['src/data/local/expo-driver.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'expo-sqlite', message: 'Use the local database in src/data/local instead.' }] },
      ],
    },
  },
];
