const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');
const path = require('path');

const { checkBuildSettings } = require('./build-settings');

// Before anything is packed: is this build allowed to use this server?
checkBuildSettings();

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Monorepo: watch workspace root so shared packages resolve under pnpm.
const workspaceRoot = path.resolve(__dirname, '../..');
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

// expo-sqlite web (SDK 58 docs): wasm assets + COOP/COEP for SharedArrayBuffer.
config.resolver.assetExts.push('wasm');
const existingEnhanceMiddleware = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (middleware) => (req, res, next) => {
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (existingEnhanceMiddleware) {
    return existingEnhanceMiddleware(middleware)(req, res, next);
  }
  return middleware(req, res, next);
};

module.exports = withNativeWind(config, {
  input: './src/global.css',
  configPath: './tailwind.config.js',
});
