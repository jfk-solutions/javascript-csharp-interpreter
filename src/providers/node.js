import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { filePaths, prepareWrites } from './paths.js';
export {NodeConsoleProvider} from './node-console.js';

const fileLimit = 1024 * 1024;
const totalLimit = 16 * fileLimit;
const flags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

async function directory(path) {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error('Expected a directory without symlinks or junctions');
}

function regular(stat) {
  if (!stat.isFile() || stat.nlink !== 1n)
    throw new Error('Expected a regular file without symlinks or hard links');
  if (stat.size > fileLimit) throw new RangeError('Provider file size limit exceeded');
}

async function checkedFile(root,path,write) {
  const parts = path.slice(1).split('/');
  const name = parts.pop();
  let parent = root;
  for (const part of parts) {
    parent = join(parent,part);
    await directory(parent);
  }
  const target = join(parent,name);
  const before = await lstat(target,{bigint:true});
  regular(before);
  if (relative(target,await realpath(target)))
    throw new Error('Expected a canonical file path within the provider directory');
  // No O_CREAT or O_TRUNC. Check the descriptor we actually received before
  // reading or writing, even on platforms without O_NOFOLLOW.
  const handle = await open(target,flags | (write ? constants.O_RDWR : constants.O_RDONLY));
  try {
    const stat = await handle.stat({bigint:true});
    regular(stat);
    if (stat.dev !== before.dev || stat.ino !== before.ino)
      throw new Error('Provider file was replaced while opening');
    return {handle,stat};
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readBytes(handle,stat,signal) {
  // Keep the allocation bounded even if another process grows the file.
  signal?.throwIfAborted();
  const bytes = new Uint8Array(Number(stat.size));
  for (let offset=0;offset<bytes.length;) {
    const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
    signal?.throwIfAborted();
    if (!bytesRead) throw new Error('Provider file changed while reading');
    offset += bytesRead;
  }
  const after = await handle.stat({bigint:true});
  signal?.throwIfAborted();
  regular(after);
  if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs)
    throw new Error('Provider file changed while reading');
  return bytes;
}

// Use a trusted directory. Node has no portable directory-relative openat
// that could secure parent components against concurrent hostile renames.
export function nodeFiles(root,paths,{writable=false,liveReads=false}={}) {
  if (typeof root !== 'string' || !root || root.includes('\0'))
    throw new TypeError('Expected a provider directory path');
  if (typeof writable !== 'boolean') throw new TypeError('Expected a boolean writable option');
  if (typeof liveReads !== 'boolean') throw new TypeError('Expected a boolean liveReads option');
  const base = resolve(root);
  const allowed = filePaths(paths);
  const authorized = new Set(allowed);
  async function checkRoot() {
    await directory(base);
    if (relative(base,await realpath(base)))
      throw new Error('Expected a provider directory without linked ancestors');
  }
  async function readFile(path,signal) {
    if (!authorized.has(path)) throw new Error('Provider path is not authorized');
    signal?.throwIfAborted();
    await checkRoot();
    signal?.throwIfAborted();
    const {handle,stat} = await checkedFile(base,path,false);
    try { return await readBytes(handle,stat,signal); }
    finally { await handle.close(); }
  }
  return Object.freeze({
    writable,
    canWrite:path=>writable && authorized.has(path),
    ...(liveReads && {readFile}),
    validate(changes) { prepareWrites(allowed,writable,changes); },
    async load() {
      await checkRoot();
      const entries = [];
      let total = 0;
      for (const path of allowed) {
        const {handle,stat} = await checkedFile(base,path,false);
        try {
          total += Number(stat.size);
          if (total > totalLimit) throw new RangeError('Provider total size limit exceeded');
          entries.push([path,await readBytes(handle,stat)]);
        } finally { await handle.close(); }
      }
      return entries;
    },
    async commit(changes) {
      const writes = prepareWrites(allowed,writable,changes);
      if (!writes.length) return;
      await checkRoot();
      const handles = [];
      try {
        // A missing, linked or inaccessible later target must not modify an
        // earlier file. Physical write failures can still leave partial edits.
        const files = new Set();
        for (const {path} of writes) {
          const {handle,stat} = await checkedFile(base,path,true);
          handles.push(handle);
          const id = stat.dev+':'+stat.ino;
          if (files.has(id)) throw new Error('Duplicate physical provider file');
          files.add(id);
        }
        for (const [i,{data}] of writes.entries()) {
          await handles[i].writeFile(data);
          await handles[i].truncate(data.length);
        }
      } finally {
        await Promise.all(handles.map(handle=>handle.close()));
      }
    }
  });
}

export class NodeFileSystemProvider {
  constructor(root,paths,options) {
    Object.assign(this,nodeFiles(root,paths,options));
    Object.freeze(this);
  }
}
