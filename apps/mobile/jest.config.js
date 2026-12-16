// Screen tests only; pure logic runs on Node's own test runner (scripts/tests).
process.env.TZ = 'UTC';

module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.tsx'],
  // The first test also waits for React Native to compile, which is slow with an empty cache.
  testTimeout: 30_000,
};
