import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from 'node:zlib';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const entries = {
  interpreter: ['Interpreter', 'src/index.js'],
  runtime: ['Runtime without project analysis', 'src/runtime.js'],
  parser: ['Parser', 'src/parser.js'],
  managed: ['Managed assemblies', 'src/managed/index.js'],
  providers: ['Browser providers', 'src/providers/index.js'],
};

async function namespaces() {
  const source = await readFile(resolve(root, 'src/clr/index.js'), 'utf8');
  const registry = source.match(/const loaders\s*=\s*new Map\(\[([\s\S]*?)\]\);/)?.[1];
  if (!registry) throw new Error('Cannot locate CLR loader registry');
  const loaders = new Map();
  for (const [, name, path] of registry.matchAll(/\[\s*['"](System[.\w]+)['"]\s*,[^\]]*?import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    loaders.set(name, resolve(root, 'src/clr', path));
  }
  if (!loaders.size || loaders.size !== registry.match(/\bimport\s*\(/g)?.length)
    throw new Error('Cannot measure all CLR loaders');
  return loaders;
}

function measure(code) {
  // Each emitted ESM file is a separate HTTP response.
  const bytes = Buffer.from(code);
  return {
    min: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    zstd: zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 19 } }).length,
  };
}

export async function measureBundles() {
  const input = Object.fromEntries(Object.entries(entries).map(([id, [, path]]) => [id, resolve(root, path)]));
  const { output } = await build({
    root, configFile: false, envFile: false, publicDir: false, logLevel: 'silent', mode: 'production',
    build: {
      target: 'es2022', minify: 'oxc', modulePreload: false, sourcemap: false,
      write: false, reportCompressedSize: false,
      rolldownOptions: {
        input, preserveEntrySignatures: 'strict',
        output: { format: 'es', entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' },
      },
    },
  });
  const chunks = new Map(), modules = new Map(), facades = new Map();
  for (const item of output) {
    if (item.type !== 'chunk') throw new Error(`Unexpected library asset: ${item.fileName}`);
    chunks.set(item.fileName, { imports: item.imports, sizes: measure(item.code) });
    for (const id of item.moduleIds) modules.set(resolve(id), item.fileName);
    if (item.facadeModuleId) facades.set(resolve(item.facadeModuleId), item.fileName);
  }

  function dependencies(path) {
    // A module shared by static and dynamic importers can lack its own facade.
    const file = facades.get(path) ?? modules.get(path);
    if (!file) throw new Error(`Missing library module: ${path}`);
    const files = new Set([file]);
    for (const name of files) {
      const chunk = chunks.get(name);
      if (!chunk) throw new Error(`Unbundled import: ${name}`);
      for (const dependency of chunk.imports) files.add(dependency);
    }
    return files;
  }

  const rows = [];
  function add(name, group, files, loaded) {
    const row = { name, group, min: 0, gzip: 0, brotli: 0, zstd: 0 };
    for (const file of files) {
      if (loaded?.has(file)) continue;
      for (const [key, size] of Object.entries(chunks.get(file).sizes)) row[key] += size;
    }
    rows.push(row);
  }
  const engine = dependencies(input.interpreter);
  for (const [id, [name]] of Object.entries(entries)) add(name, 'entry', dependencies(input[id]));
  for (const [name, path] of await namespaces()) add(name, 'optional', dependencies(path), engine);
  add('Virtual file storage', 'optional', dependencies(resolve(root, 'src/clr/virtual-files.js')), engine);
  add('File provider session', 'optional', dependencies(resolve(root, 'src/providers/session.js')), engine);
  add('Cooperative call analysis', 'optional', dependencies(resolve(root, 'src/runtime/cooperative-analysis.js')), engine);
  for (const id of ['managed','providers']) {
    const [name,path] = entries[id];
    add(name, 'optional', dependencies(resolve(root,path)), engine);
  }
  add('All browser modules', 'total', chunks.keys());
  return { rows, files: chunks.size };
}

if (import.meta.main) console.log(JSON.stringify(await measureBundles()));
