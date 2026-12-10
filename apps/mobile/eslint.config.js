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
];
