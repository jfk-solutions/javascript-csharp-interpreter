import { defineConfig } from 'vite';
import { execFileSync } from 'node:child_process';

const checks = execFileSync(process.execPath,['scripts/coverage-summary.mjs'],{encoding:'utf8'});
export default defineConfig({
  define: { __CHECKS__: JSON.stringify(JSON.parse(checks)) },
  root: 'site',
  base: './',
  worker: { format: 'es' },
  build: { outDir: '../dist', emptyOutDir: true },
});
