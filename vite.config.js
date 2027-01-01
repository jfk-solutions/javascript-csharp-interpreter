import { defineConfig } from 'vite';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { generateDocs } from './scripts/generate-docs.mjs';

const checks = execFileSync(process.execPath,['scripts/coverage-summary.mjs'],{encoding:'utf8'});
const sizes = execFileSync(process.execPath,['scripts/bundle-sizes.mjs'],{encoding:'utf8'});
const input = [resolve('site/index.html'),...generateDocs()];
export default defineConfig({
  define: { __CHECKS__: JSON.stringify(JSON.parse(checks)), __SIZES__: JSON.stringify(JSON.parse(sizes)) },
  plugins:[{
    name:'guide-pages',
    configureServer(server) {
      server.watcher.add(resolve('docs'));
      server.watcher.on('change',file=>{
        if (file.endsWith('.md')) generateDocs();
      });
    }
  }],
  root: 'site',
  base: './',
  worker: { format: 'es' },
  build: { outDir: '../dist', emptyOutDir: true, license:{fileName:'licenses.md'}, rolldownOptions:{input} },
});
