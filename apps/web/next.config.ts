import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Monorepo: transpile shared workspace packages that ship TS sources.
  transpilePackages: ['@meditrack/types', '@meditrack/validation', '@meditrack/ui-tokens'],
  experimental: {
    optimizePackageImports: ['@meditrack/ui-tokens'],
  },
};

export default nextConfig;
