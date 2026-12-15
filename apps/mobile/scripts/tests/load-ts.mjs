/**
 * Loads a TypeScript module (and its relative / @meditrack imports) in Node
 * using the project's own compiler, so tests run the real source files.
 * Only for modules without React Native or Expo imports.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const mobile = join(dirname(fileURLToPath(import.meta.url)), '../..');
const cache = new Map();

function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const nodeRequire = createRequire(file);
  const require = (id) => {
    if (id.startsWith('@meditrack/')) {
      return load(join(mobile, '../../packages', id.slice(11), 'src/index.ts'));
    }
    if (id.startsWith('.')) {
      const path = resolve(dirname(file), `${id}.ts`);
      if (existsSync(path)) return load(path);
    }
    return nodeRequire(id);
  };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, require);
  return module.exports;
}

/** @param {string} path relative to apps/mobile */
export const loadTs = (path) => load(join(mobile, path));
