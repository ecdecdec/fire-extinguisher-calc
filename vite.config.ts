import path from 'node:path';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

const repoRoot = __dirname;
const jsDir = path.resolve(repoRoot, 'js').replace(/\\/g, '/');
const pkg = JSON.parse(fs.readFileSync(path.resolve(repoRoot, 'package.json'), 'utf8')) as {
  version: string;
};

// Превращает UMD-модули расчётного ядра из ../js/*.js в стандартные ES-модули
// без изменения самих исходников и без засорения window.
const UMD_MODULES = new Set([
  'norms.js',
  'signs.js',
  'engine.js',
  'presets.js',
  'plan.js',
  'library.js',
  'report.js',
  'share.js',
  'vision.js',
]);

function firecalcUmdPlugin(): Plugin {
  return {
    name: 'firecalc-umd-esm',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?')[0].replace(/\\/g, '/');
      if (!cleanId.startsWith(jsDir + '/')) return null;
      const base = cleanId.slice(jsDir.length + 1);
      if (!UMD_MODULES.has(base)) return null;

      const reqMatches = [...code.matchAll(/require\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)];
      const seen = new Set<string>();
      const imports: string[] = [];
      const mapEntries: string[] = [];

      reqMatches.forEach((m, idx) => {
        const spec = m[1];
        if (!spec || seen.has(spec)) return;
        seen.add(spec);
        const varName = '__umdDep' + idx;
        imports.push(`import ${varName} from ${JSON.stringify(spec)};`);
        mapEntries.push(`${JSON.stringify(spec)}: ${varName}`);
      });

      const wrapped = [
        ...imports,
        `const __umdDeps = { ${mapEntries.join(', ')} };`,
        `function require(spec) {`,
        `  if (Object.prototype.hasOwnProperty.call(__umdDeps, spec)) return __umdDeps[spec];`,
        `  throw new Error('Unknown UMD dependency: ' + spec);`,
        `}`,
        `const module = { exports: {} };`,
        `const exports = module.exports;`,
        code,
        `export default module.exports;`,
      ].join('\n');

      return { code: wrapped, map: null };
    },
  };
}

export default defineConfig({
  root: path.resolve(repoRoot, 'app'),
  base: './',
  plugins: [firecalcUmdPlugin(), vue()],
  resolve: {
    alias: {
      '@': path.resolve(repoRoot, 'app/src'),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    outDir: path.resolve(repoRoot, 'dist'),
    emptyOutDir: true,
    target: ['es2019', 'chrome79'],
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.spec.ts'],
    globals: false,
  },
});
