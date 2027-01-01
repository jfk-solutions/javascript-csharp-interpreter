import {filePaths,prepareWrites} from './paths.js';

const fileLimit = 1024 * 1024;
const totalLimit = 16 * fileLimit;

// Resolve only paths authorized by the host. Never enumerate the directory,
// request permissions or create a missing file or directory.
export function browserFiles(directoryHandle,paths,{writable=false,liveReads=false}={}) {
  if (typeof directoryHandle?.getFileHandle!=='function')
    throw new TypeError('Expected a browser directory handle');
  if (typeof writable!=='boolean') throw new TypeError('Expected a boolean writable option');
  if (typeof liveReads!=='boolean') throw new TypeError('Expected a boolean liveReads option');
  const allowed = filePaths(paths);
  const authorized = new Set(allowed);
  async function resolve(path,signal) {
    signal?.throwIfAborted();
    const parts = path.slice(1).split('/');
    const file = parts.pop();
    let directory = directoryHandle;
    for (const part of parts) {
      directory = await directory.getDirectoryHandle(part,{create:false});
      signal?.throwIfAborted();
    }
    return directory.getFileHandle(file,{create:false});
  }
  async function readBytes(path,limit,signal) {
    const handle = await resolve(path,signal);
    signal?.throwIfAborted();
    const file = await handle.getFile();
    signal?.throwIfAborted();
    if (file.size>limit) throw new RangeError('Browser file size limit exceeded');
    const data = new Uint8Array(await file.arrayBuffer());
    signal?.throwIfAborted();
    if (data.byteLength>limit) throw new RangeError('Browser file size limit exceeded');
    return data;
  }
  async function readFile(path,signal) {
    if (!authorized.has(path)) throw new Error('Provider path is not authorized');
    return readBytes(path,fileLimit,signal);
  }
  async function load() {
    const entries = [];
    let total = 0;
    for (const path of allowed) {
      const data = await readBytes(path,Math.min(fileLimit,totalLimit-total));
      total += data.byteLength;
      entries.push([path,data]);
    }
    return entries;
  }
  async function commit(changes) {
    const writes = prepareWrites(allowed,writable,changes);
    // Validate the entire batch and find every existing file before opening
    // a writer. Each close publishes one file, not a multi-file transaction.
    const pending = [];
    for (const {path,data} of writes) {
      const handle = await resolve(path);
      if (typeof handle.createWritable !== 'function')
        throw new TypeError('Browser file does not support writing');
      pending.push({handle,data});
    }
    for (const {handle,data} of pending) {
      const stream = await handle.createWritable();
      try {
        await stream.write(data);
        await stream.close();
      } catch (error) {
        try { await stream.abort(); } catch { /* Preserve the original failure. */ }
        throw error;
      }
    }
  }
  function validate(changes) { prepareWrites(allowed,writable,changes); }
  const canWrite = path=>writable && authorized.has(path);
  return Object.freeze({writable,canWrite,load,validate,commit,...(liveReads && {readFile})});
}

export class BrowserFileSystemProvider {
  constructor(directoryHandle,paths,options) {
    Object.assign(this,browserFiles(directoryHandle,paths,options));
    Object.freeze(this);
  }
}
