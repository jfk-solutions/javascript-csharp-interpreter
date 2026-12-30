import { defineConfig } from 'vite';
export default defineConfig({
  root: 'site',
  base: './',
  worker: { format: 'es' },
  build: { outDir: '../dist', emptyOutDir: true },
});
