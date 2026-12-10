// NativeWind v4 + Expo SDK 58: babel-preset-expo with nativewind/babel preset.
// Reanimated plugin must be listed last (components may not use Reanimated in
// Phase 1, but the plugin is required by react-native-reanimated itself).
module.exports = function (api) {
  api.cache(true);
  return {
    presets: [['babel-preset-expo', { jsxImportSource: 'nativewind' }], 'nativewind/babel'],
    plugins: ['react-native-reanimated/plugin'],
  };
};
