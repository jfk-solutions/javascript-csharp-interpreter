import { Thrown, makeException } from '../runtime/errors.js';
import { SearchOption, searchFiles } from './file-search.js';
import { memoryStream } from './memory-stream.js';
import { stringReader } from './string-reader.js';
import { streamText } from './stream-text.js';
import { deferred, isDeferred, iterate } from './sequence.js';
import { captureFileData } from './virtual-file-data.js';

// A virtual path never reaches an operating system API. Both slash styles
// resolve against one case-sensitive root. Returned paths use forward slashes.
const FileAttributes = Object.freeze({
  ReadOnly:1, Hidden:2, System:4, Directory:16, Archive:32, Normal:128, ReparsePoint:1024
});
const limit = 1048576;
const arrayType = Symbol.for('csharp.arrayType');
function typed(items,type) {
  return Object.defineProperty(items,arrayType,{value:type + '[]'});
}
function dataAt(array,index) {
  const field = Object.getOwnPropertyDescriptor(array,index);
  if (field && !Object.hasOwn(field,'value')) throw new TypeError('Expected virtual file data');
  return field?.value;
}

export function virtualFiles(entries,context = {}) {
  const {tick = () => {},tag} = context;
  const openVirtualFile = context.openVirtualFile ?? memoryStream(context).readOnlyFile;
  const createVirtualFile = context.createVirtualFile ?? memoryStream(context).writableFile;
  const openVirtualReader = context.openVirtualReader ?? streamText(context).classes.StreamReader;
  const reader = stringReader(context);
  let files, directories, encoded;
  const writable = context.virtualWritable === true;
  const written = new Map();
  let writtenBytes = 0;
  let pathSize = 0;
  function reserve(path,replacing) {
    if ((!replacing && files.size + directories.size >= 100000) ||
        pathSize + path.length - (replacing?.length ?? 0) > 16 * limit)
      throw new RangeError('Virtual file index limit');
    pathSize += path.length;
  }
  function pathText(value) {
    if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('Expected a virtual path');
    if (value.length > limit) throw new RangeError('Virtual path too long');
    return value.includes('\\') ? value.replaceAll('\\','/') : value;
  }
  // Host entries are always rooted. Only script lookups use the working directory.
  let cwd = '/';
  let aliases, prefixes;
  function resolve(value,forRead = false) {
    if (forRead === true) {
      if (value == null) throw new Thrown(makeException('ArgumentNullException','Missing virtual path.',null,'path'));
      if (value === '' || typeof value === 'string' && value.includes('\0'))
        throw new Thrown(makeException('ArgumentException','Invalid virtual path.',null,'path'));
    }
    let raw = pathText(value);
    if (raw.startsWith('/')) return normalize(raw,forRead,'/',prefixes);
    if (aliases) {
      const slash = raw.indexOf('/');
      const mapped = aliases.get(slash < 0 ? raw : raw.slice(0,slash));
      if (mapped !== undefined) raw = mapped + (slash < 0 ? '' : raw.slice(slash));
    }
    return normalize(raw,forRead,cwd);
  }
  function normalize(raw,forRead=false,base='/',rootPrefixes) {
    let parts = base==='/' || raw.startsWith('/') ? [] : base.slice(1).split('/');
    for (const part of raw.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length && forRead === true)
          throw new Thrown(makeException('UnauthorizedAccessException','Path leaves virtual root'));
        if (!parts.length) throw new RangeError('Path leaves virtual root');
        parts.pop();
      } else {
        if (parts.length >= 256) throw new RangeError('Virtual directory depth limit');
        parts.push(part);
      }
    }
    // Match whole normalized segments. A more specific prefix wins, even
    // when it was registered first. Substituted targets are never re-scanned.
    if (rootPrefixes) {
      let node = rootPrefixes, target, matched;
      for (let i=0;i<parts.length;i++) {
        node = node.children.get(parts[i]);
        if (!node) break;
        if (node.target) { target = node.target; matched = i+1; }
      }
      if (target) {
        if (target.length+parts.length-matched>256) throw new RangeError('Virtual directory depth limit');
        parts = target.concat(parts.slice(matched));
      }
    }
    const path = '/' + parts.join('/');
    if (path.length > limit) throw new RangeError('Virtual path too long');
    return path;
  }
  function directory(path) {
    const result = directories.get(path);
    if (!result) throw new Thrown(makeException('DirectoryNotFoundException','Virtual directory not found'));
    return result;
  }
  function createDirectory(path) {
    reserve(path);
    directories.set(path,{files:[],directories:[]});
  }
  function initialize(entries) {
    files = new Map();
    directories = new Map();
    encoded = new Map();
    pathSize = 0;
    createDirectory('/');
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length < 1 || entry.length > 2)
        throw new TypeError('Expected a virtual path and optional file text');
      const raw = dataAt(entry,0), data = captureFileData(dataAt(entry,1));
      if (typeof data === 'string' && data.length > limit) throw new RangeError('Virtual file too large');
      const path = normalize(pathText(raw));
      const isDirectory = pathText(raw).endsWith('/');
      if (isDirectory && data !== undefined) throw new TypeError('Virtual directories cannot contain file text or metadata');
      if (isDirectory && directories.has(path)) continue;
      if (directories.has(path) || files.has(path)) throw new Error('Duplicate virtual path');
      const parts = path.slice(1).split('/');
      let parent = '/';
      for (let i=0;i<parts.length-(isDirectory ? 0 : 1);i++) {
        const child = parent === '/' ? '/' + parts[i] : parent + '/' + parts[i];
        if (files.has(child)) throw new Error('Virtual file used as directory');
        if (!directories.has(child)) {
          directory(parent).directories.push(child);
          createDirectory(child);
        }
        parent = child;
      }
      if (isDirectory) continue;
      reserve(path);
      directory(parent).files.push(path);
      files.set(path,data);
      if (data instanceof Uint8Array) encoded.set(path,data);
    }
  }
  // All entries have already been detached and validated by the mount.
  // Build fresh indexes synchronously, keeping the old tree on any failure.
  function reload(entries) {
    const saved = {files,directories,encoded,pathSize};
    try {
      initialize(entries);
      directory(cwd);
      if (aliases) for (const target of aliases.values()) directory(target);
    } catch (error) {
      ({files,directories,encoded,pathSize} = saved);
      throw error;
    }
    written.clear();
    writtenBytes = 0;
  }
  initialize(entries);
  // Host entries and destinations are canonical mount paths, including on
  // provider refresh. Only script paths and the initial cwd use aliases.
  if (context.virtualPathAliases) {
    aliases = new Map();
    for (const [prefix,target] of Object.entries(context.virtualPathAliases)) {
      const full = normalize(pathText(target));
      directory(full);
      aliases.set(prefix,full);
      if (!prefix.startsWith('/')) continue;
      let node = prefixes ??= {children:new Map()};
      for (const segment of prefix.slice(1).split('/')) {
        if (!node.children.has(segment)) node.children.set(segment,{children:new Map()});
        node = node.children.get(segment);
      }
      node.target = full==='/' ? [] : full.slice(1).split('/');
    }
  }
  cwd = resolve(context.virtualWorkingDirectory ?? '/');
  directory(cwd);
  const mount = context.fileMount;
  // Stored data is replaced, never edited in place. The private snapshot
  // shares immutable entries until the host explicitly asks for a diff.
  mount?.attach(()=>[
    ...Array.from(directories.keys(),key=>[key==='/' ? key : key+'/']),
    ...files
  ],context.signal,reload,context.notifyRefresh);
  context.signal?.addEventListener('abort',()=>{
    files.clear();
    directories.clear();
    encoded.clear();
    written.clear();
  },{once:true});
  function exists(store,path) {
    if (!path || typeof path !== 'string') return false;
    try { return store.has(resolve(path)); }
    catch { return false; }
  }
  function listing(path,filter,args,withInfo,lazy = false) {
    const type = !withInfo ? 'string' : filter === 'files' ? 'FileInfo' :
      filter === 'directories' ? 'DirectoryInfo' : 'FileSystemInfo';
    const result = searchFiles(directory,path,filter,args,withInfo ? info : child=>child,tick,lazy);
    if (!lazy) return typed(result,type);
    tag?.(result,'IEnumerable<'+type+'>','System.Collections.Generic.IEnumerable<'+type+'>');
    return result;
  }
  function fileName(value) {
    const path = pathText(value);
    return path.slice(path.lastIndexOf('/') + 1);
  }
  function content(path) {
    if (!files.has(path)) throw new Thrown(makeException('FileNotFoundException','Virtual file not found'));
    return decode(files.get(path));
  }
  function decode(text) {
    if (text instanceof Uint8Array) {
      // Like StreamReader, consume one matching preamble and otherwise use
      // UTF-8. Never replace the mounted bytes with their decoded form.
      const encoding = text[0]===0xff && text[1]===0xfe ? 'utf-16le'
        : text[0]===0xfe && text[1]===0xff ? 'utf-16be' : 'utf-8';
      for (let i=0;i<text.length;i+=1024) tick();
      return new TextDecoder(encoding).decode(text);
    }
    if (typeof text !== 'string') throw new Thrown(makeException('UnauthorizedAccessException','Virtual file content was not provided'));
    return text;
  }
  function readText(path) {
    const text = content(path);
    return typeof files.get(path)==='string' && text.startsWith('\uFEFF') ? text.slice(1) : text;
  }
  function fileBytes(path) {
    if (!encoded.has(path)) encoded.set(path,new TextEncoder().encode(content(path)));
    return encoded.get(path);
  }
  function openRead(full) {
    if (directories.has(full))
      throw new Thrown(makeException('UnauthorizedAccessException','Cannot open a virtual directory as a file.'));
    if (!files.has(full)) directory(full.slice(0,full.lastIndexOf('/')) || '/');
    return openVirtualFile(full,fileBytes(full));
  }
  function openText(path,...options) {
    return openFullText(resolve(path,true),...options);
  }
  function openFullText(full,...options) {
    // Unlike the stream overload, the path constructor owns the handle.
    if (options.length > 3 || (typeof options[0] === 'boolean' && options.length !== 1))
      throw new TypeError('Expected path, optional encoding, BOM detection and buffer size');
    if (options[0] === null)
      throw new Thrown(makeException('ArgumentNullException','Missing encoding.',null,'encoding'));
    const handle = openRead(full);
    try { return openVirtualReader(handle,...options); }
    catch (error) { handle.Dispose(); throw error; }
  }
  function* lines(path,text = readText(path)) {
    const source = reader(text);
    try {
      for (let line; (line = source.ReadLine()) !== null;) yield line;
    } finally { source.Dispose(); }
  }
  // The host snapshot is copied into these per-session maps on construction.
  // Build and validate the entire edit before mutating any reachable entry.
  function checkWrite(full) {
    if (mount && !mount.canWrite(full))
      throw new Thrown(makeException('UnauthorizedAccessException','Read-only virtual mount.'));
    return full;
  }
  function writePath(path,check = true) {
    if (context.signal?.aborted)
      throw new Thrown(makeException('ObjectDisposedException','Virtual tree disposed.'));
    if (typeof path === 'string') {
      if (path.length > limit) throw new RangeError('Virtual path too long');
      for (let i=0;i<path.length;i+=1024) tick();
    }
    const full = resolve(path,true);
    return check ? checkWrite(full) : full;
  }
  function linesText(source) {
    if (source == null) throw new Thrown(makeException('ArgumentNullException','Missing lines.',null,'contents'));
    const newLine = context.newLine === '\r\n' ? '\r\n' : '\n';
    const lines = [];
    let length = 0;
    function add(line) {
      if (line !== null && typeof line !== 'string') throw new TypeError('Expected virtual file text lines');
      length += (line?.length ?? 0) + newLine.length;
      if (length > limit) throw new RangeError('Virtual file too large');
      lines.push(line ?? '',newLine);
    }
    if (Array.isArray(source)) {
      // Only own data slots, including those of array-backed List<string>.
      for (let i=0;i<source.length;i++) {
        tick();
        add(dataAt(source,i));
      }
    } else if (isDeferred(source) || source instanceof Set) {
      for (const line of iterate(source,tick)) add(line);
    } else throw new TypeError('Expected a managed sequence of virtual file text lines');
    return lines.join('');
  }
  function writeFile(path,data,append,asLines) {
    const full = writePath(path);
    if (directories.has(full) || /[\\/]$/.test(path))
      throw new Thrown(makeException('UnauthorizedAccessException','Cannot write a directory as a file.'));
    const parent = directory(full.slice(0,full.lastIndexOf('/')) || '/');
    // Appending requires the old contents. Never substitute empty text for
    // a name-only or metadata-only entry. Materialize before publishing so
    // File.ReadLines can safely be the source of a write to the same path.
    const raw = append && files.get(full);
    const prefix = append && files.has(full) && !(raw instanceof Uint8Array) ? content(full) : '';
    const suffix = asLines ? linesText(data) : data ?? '';
    if (typeof suffix !== 'string') throw new TypeError('Expected a virtual path and text');
    if (context.signal?.aborted) throw new Thrown(makeException('ObjectDisposedException','Virtual tree disposed.'));
    // Enumerating deferred lines may itself remove or replace the parent.
    if (asLines && (directories.get(full.slice(0,full.lastIndexOf('/')) || '/') !== parent || directories.has(full)))
      throw new Thrown(makeException('IOException','Virtual destination changed while enumerating lines.'));
    if (prefix.length + suffix.length > limit) throw new RangeError('Virtual file too large');
    const text = prefix + suffix;
    for (let i=0;i<text.length;i+=1024) tick();
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > limit) throw new RangeError('Virtual file too large');
    if (raw instanceof Uint8Array) {
      // Appending UTF-8 text must not transcode an existing binary prefix.
      if (raw.length + bytes.length > limit) throw new RangeError('Virtual file too large');
      const combined = new Uint8Array(raw.length + bytes.length);
      combined.set(raw);
      combined.set(bytes,raw.length);
      return publish(full,parent,combined,combined);
    }
    publish(full,parent,text,bytes);
  }
  function removeFile(full) {
    const siblings = directory(full.slice(0,full.lastIndexOf('/')) || '/').files;
    siblings.splice(siblings.indexOf(full),1);
    forgetFile(full);
  }
  function forgetFile(full) {
    files.delete(full);
    encoded.delete(full);
    writtenBytes -= written.get(full) ?? 0;
    written.delete(full);
    pathSize -= full.length;
  }
  function publish(full,parent,text,bytes,moving) {
    const total = writtenBytes - (written.get(full) ?? 0) - (written.get(moving) ?? 0) + bytes.length;
    if (total > 16 * limit) throw new RangeError('Virtual write limit');
    const created = !files.has(full);
    const previous = encoded.get(full) ?? (typeof files.get(full)==='string' ? fileBytes(full) : undefined);
    const changed = created || files.get(full)!==text && (!previous || previous.length!==bytes.length ||
      previous.some((byte,i)=>bytes[i]!==byte));
    if (created) {
      reserve(full,moving);
      parent.files.push(full);
    }
    // Validate all limits before detaching the source. Watcher callbacks
    // see a single committed move, even if a callback subsequently throws.
    if (moving) removeFile(moving);
    // Replace instead of mutating bytes held by earlier read-only streams.
    writtenBytes = total;
    written.set(full,bytes.length);
    files.set(full,text);
    encoded.set(full,bytes);
    if (moving) context.notify?.(full,'Renamed',moving);
    else if (changed) context.notify?.(full,created ? 'Created' : 'Changed');
  }
  function writer(append,asLines) {
    return function(path,data) {
      if (arguments.length !== 2) throw new TypeError('Expected a virtual path and contents');
      writeFile(path,data,append,asLines);
    };
  }
  function mutableFile(path,check = true) {
    if (!writable) throw new Thrown(makeException('UnauthorizedAccessException','The virtual file tree is read-only.'));
    const full = writePath(path,check);
    if (directories.has(full) || /[\\/]$/.test(path))
      throw new Thrown(makeException('UnauthorizedAccessException','Expected a virtual file.'));
    return full;
  }
  function transfer(move) {
    return function(source,destination,overwrite = false) {
      if (arguments.length>3 || typeof overwrite!=='boolean') throw new TypeError('Expected two paths and optional overwrite flag');
      const from = mutableFile(source,move), to = mutableFile(destination);
      const data = files.get(from);
      const text = data instanceof Uint8Array ? data : content(from);
      if (from===to) {
        if (move) return;
        throw new Thrown(makeException('IOException','Source and destination are the same virtual file.'));
      }
      const parent = directory(to.slice(0,to.lastIndexOf('/')) || '/');
      if (!overwrite && files.has(to)) throw new Thrown(makeException('IOException','Destination already exists.'));
      for (let i=0;i<text.length;i+=1024) tick();
      const bytes = fileBytes(from);
      if (bytes.length>limit) throw new RangeError('Virtual file too large');
      // Byte identity also identifies a file revision for open writers.
      // Copying a backup back or moving away and back must not revive
      // handles to a deleted revision, even if its contents are identical.
      const snapshot = bytes.slice();
      publish(to,parent,typeof text === 'string' ? text : snapshot,snapshot,move ? from : undefined);
    };
  }
  function writeBytes(full,bytes) {
    const parent = directory(full.slice(0,full.lastIndexOf('/')) || '/');
    publish(full,parent,bytes,bytes);
  }
  function writableHandle(full,last,readable,append) {
    return createVirtualFile(full,bytes=>{
      // Never restore a file that has since been deleted, moved or replaced.
      if (encoded.get(full)!==last) throw new Thrown(makeException('IOException','Virtual file was replaced.'));
      writeBytes(full,bytes);
      last = bytes;
    },last,readable,append);
  }
  const File = Object.freeze({
    Create(path) {
      if (arguments.length!==1) throw new TypeError('Expected a file path');
      return FileStream(path,FileMode.Create);
    },
    WriteAllBytes(path,bytes) {
      const full = mutableFile(path);
      if (!Array.isArray(bytes) || arguments.length!==2) throw new TypeError('Expected a byte array');
      if (bytes.length>limit) throw new RangeError('Virtual file too large');
      const copy = new Uint8Array(bytes.length);
      for (let i=0;i<bytes.length;i++) {
        tick();
        const byte = dataAt(bytes,i);
        if (!Number.isInteger(byte) || byte<0 || byte>255) throw new TypeError('Expected a byte');
        copy[i] = byte;
      }
      writeBytes(full,copy);
    },
    Copy:transfer(false), Move:transfer(true),
    Delete(path) {
      if (arguments.length!==1) throw new TypeError('Expected a file path');
      const full = mutableFile(path);
      if (!files.has(full)) return;
      removeFile(full);
      context.notify?.(full,'Deleted');
    },
    ...(writable && {
      WriteAllText:writer(false,false), AppendAllText:writer(true,false),
      WriteAllLines:writer(false,true), AppendAllLines:writer(true,true)
    }),
    Exists: path => exists(files,path),
    ReadAllText:path=>readText(resolve(path)),
    OpenRead:path=>openRead(resolve(path,true)),
    OpenText:path=>openText(path),
    ReadAllBytes(path) {
      // Streams may share the private UTF-8 storage. Script arrays never do.
      return byteArray(fileBytes(resolve(path)));
    },
    ReadAllLines(path) {
      return typed(Array.from(lines(resolve(path))),'string');
    },
    ReadLines(path) {
      const full = resolve(path);
      content(full); // Reject inaccessible files before returning an enumerable.
      return deferred(()=>lines(full));
    }
  });
  function byteArray(source) {
    if (source.length > limit) throw new RangeError('Virtual file byte limit');
    const bytes = [];
    for (let i=0;i<source.length;i++) {
      tick();
      bytes.push(source[i]);
    }
    return typed(bytes,'byte');
  }
  if (mount?.readFile && context.registerCooperative) {
    for (const name of ['ReadAllText','ReadAllBytes','ReadAllLines']) {
      context.registerCooperative(File,name,path=>{
        const full = resolve(path,true);
        const tree = files, initial = files.get(full);
        // Never materialize metadata-only files, resurrect deletes or replace
        // locally edited content with an older version from a provider.
        if (written.has(full) || !(typeof initial==='string' || initial instanceof Uint8Array))
          return File[name](path);
        // The mount is shared, but each live read belongs to its invoking entry.
        const signal = context.entrySignal?.() ?? context.signal;
        const resume = context.capture();
        return (async()=>{
          let data;
          if (signal?.aborted) throw new Error('Instance disposed');
          try { data = await mount.readFile(full,signal); }
          catch {
            if (signal?.aborted) throw new Error('Instance disposed');
            throw new Thrown(makeException('IOException','The file provider could not read the file.'));
          }
          if (signal?.aborted) throw new Error('Instance disposed');
          return resume(()=>{
            if (data===undefined || tree!==files || written.has(full) || !files.has(full)) return File[name](path);
            if (!(data instanceof Uint8Array) || data.byteLength>limit)
              throw new Thrown(makeException('IOException','Invalid file provider response.'));
            if (name==='ReadAllBytes') return byteArray(data);
            const text = decode(data);
            return name==='ReadAllText' ? text : typed(Array.from(lines(full,text)),'string');
          });
        })();
      });
    }
  }
  function makeDirectories(full) {
    const pending = [];
    let parent = '/', size = pathSize;
    for (const part of full.slice(1).split('/')) {
      tick();
      const child = parent === '/' ? '/'+part : parent+'/'+part;
      if (files.has(child))
        throw new Thrown(makeException('IOException','A file already exists at this virtual path.'));
      if (!directories.has(child)) {
        checkWrite(child);
        size += child.length;
        if (size > 16*limit || files.size + directories.size + pending.length >= 100000)
          throw new RangeError('Virtual file index limit');
        pending.push([parent,child]);
      }
      parent = child;
    }
    for (const [prefix,child] of pending) {
      createDirectory(child);
      directory(prefix).directories.push(child);
    }
    if (context.notify) for (const [,child] of pending) context.notify(child,'Created');
  }
  const Directory = Object.freeze({
    GetCurrentDirectory:()=>cwd,
    Delete(path,recursive = false) {
      if (!writable) throw new Thrown(makeException('UnauthorizedAccessException','The virtual file tree is read-only.'));
      if (typeof recursive!=='boolean' || arguments.length>2) throw new TypeError('Expected a directory and optional recursive flag');
      const full = writePath(path);
      const root = directory(full);
      const contains = target=>target===full || target.startsWith(full+'/');
      if (full==='/' || contains(cwd) || aliases && [...aliases.values()].some(contains))
        throw new Thrown(makeException('IOException','Cannot delete a mounted virtual root or working directory.'));
      if (!recursive && (root.files.length || root.directories.length))
        throw new Thrown(makeException('IOException','Virtual directory is not empty.'));
      // Collect the complete subtree before mutation. A budget failure in
      // traversal cannot leave the directory index half detached.
      const dirs = [full], paths = [];
      for (const dir of dirs) {
        tick();
        checkWrite(dir);
        const children = directory(dir);
        for (const child of children.directories) dirs.push(child);
        for (const file of children.files) { tick(); paths.push(checkWrite(file)); }
      }
      const siblings = directory(full.slice(0,full.lastIndexOf('/')) || '/').directories;
      siblings.splice(siblings.indexOf(full),1);
      for (const file of paths) forgetFile(file);
      dirs.reverse();
      for (const dir of dirs) { directories.delete(dir); pathSize -= dir.length; }
      if (context.notify) {
        for (const file of paths) context.notify(file,'Deleted');
        for (const dir of dirs) context.notify(dir,'Deleted');
      }
    },
    CreateDirectory(path,...extra) {
      if (writable && extra.length) throw new TypeError('Expected one virtual directory path');
      const full = writable ? writePath(path,false) : resolve(path);
      if (directories.has(full)) return info(full,true);
      if (files.has(full)) throw new Thrown(makeException('IOException','A file already exists at this virtual path.'));
      if (writable) {
        makeDirectories(full);
        return info(full,true);
      }
      throw new Thrown(makeException('UnauthorizedAccessException','The virtual file tree is read-only.'));
    },
    Exists: path => exists(directories,path),
    GetParent:path=>parentInfo(resolve(path)),
    GetFiles: (path,...args) => listing(resolve(path,true),'files',args,false),
    GetDirectories: (path,...args) => listing(resolve(path,true),'directories',args,false),
    GetFileSystemEntries: (path,...args) => listing(resolve(path,true),undefined,args,false),
    EnumerateFiles: (path,...args) => listing(resolve(path,true),'files',args,false,true),
    EnumerateDirectories: (path,...args) => listing(resolve(path,true),'directories',args,false,true),
    EnumerateFileSystemEntries: (path,...args) => listing(resolve(path,true),undefined,args,false,true)
  });
  const Path = Object.freeze({
    GetRandomFileName() {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(11));
      const alphabet = 'abcdefghijklmnopqrstuvwxyz012345';
      const name = Array.from(bytes,b=>alphabet[b & 31]).join('');
      return name.slice(0,8)+'.'+name.slice(8);
    },
    HasExtension:path=>!!Path.GetExtension(path),
    ChangeExtension(value,extension) {
      if (value==null || value==='') return value;
      const path = pathText(value);
      const last = path.lastIndexOf('.');
      const stem = last>path.lastIndexOf('/') ? path.slice(0,last) : path;
      if (extension==null) return stem;
      const suffix = pathText(extension);
      const result = stem+(suffix.startsWith('.') ? '' : '.')+suffix;
      if (result.length>limit) throw new RangeError('Virtual path too long');
      return result;
    },
    GetFullPath:resolve,
    DirectorySeparatorChar:'/',
    AltDirectorySeparatorChar:'/',
    IsPathRooted: path => path != null && pathText(path).startsWith('/'),
    GetPathRoot: path => path == null || path === '' ? null : Path.IsPathRooted(path) ? '/' : '',
    Exists: path => File.Exists(path) || Directory.Exists(path),
    Combine(...parts) {
      let result = '';
      for (const raw of parts) {
        const part = pathText(raw);
        if (!part) continue;
        if (!result || part.startsWith('/')) result = part;
        else result += (result.endsWith('/') ? '' : '/') + part;
        if (result.length > limit) throw new RangeError('Virtual path too long');
      }
      return result;
    },
    GetFileName: path => path == null ? null : fileName(path),
    GetFileNameWithoutExtension(path) {
      if (path == null) return null;
      const name = fileName(path), dot = name.lastIndexOf('.');
      return dot < 0 ? name : name.slice(0,dot);
    },
    GetDirectoryName(value) {
      if (value == null) return null;
      const path = pathText(value);
      if (!path || path === '/') return null;
      const index = path.lastIndexOf('/');
      return index === 0 ? '/' : index < 0 ? '' : path.slice(0,index);
    },
    GetExtension(path) {
      if (path == null) return null;
      const name = fileName(path), dot = name.lastIndexOf('.');
      return dot < 0 || dot === name.length-1 ? '' : name.slice(dot);
    }
  });
  function parentInfo(full) {
    const parent = Path.GetDirectoryName(full);
    return parent == null ? null : info(parent,true);
  }
  // Listing results are already canonical. Never feed their paths through
  // script alias matching again when constructing or opening file handles.
  function info(FullName,isDirectory,path=FullName) {
    const Name = fileName(FullName) || '/';
    const Exists = (isDirectory ? directories : files).has(FullName);
    const kind = isDirectory ? 'DirectoryInfo' : 'FileInfo';
    const hidden = Name.startsWith('.') ? FileAttributes.Hidden : 0;
    const result = {
      FullName, Name, Exists, Extension:Path.GetExtension(Name),
      Attributes:isDirectory ? FileAttributes.Directory | hidden : hidden || FileAttributes.Normal,
      ToString:() => path
    };
    if (isDirectory) {
      Object.defineProperty(result,'Parent',{get:()=>parentInfo(FullName)});
      result.GetFileSystemInfos = (...args) => listing(FullName,undefined,args,true);
      result.GetFiles = (...args) => listing(FullName,'files',args,true);
      result.GetDirectories = (...args) => listing(FullName,'directories',args,true);
      result.EnumerateFileSystemInfos = (...args) => listing(FullName,undefined,args,true,true);
      result.EnumerateFiles = (...args) => listing(FullName,'files',args,true,true);
      result.EnumerateDirectories = (...args) => listing(FullName,'directories',args,true,true);
    } else {
      result.DirectoryName = Path.GetDirectoryName(FullName);
      result.OpenRead = ()=>openRead(FullName);
      result.OpenText = ()=>openFullText(FullName);
      Object.defineProperties(result,{
        Directory:{get:()=>parentInfo(FullName)},
        Length:{get:()=>{
          const value = files.get(FullName);
          return typeof value === 'object' ? value.byteLength : fileBytes(FullName).length;
        }}
      });
    }
    tag?.(result,kind,'System.IO.' + kind,'FileSystemInfo','System.IO.FileSystemInfo');
    return Object.freeze(result);
  }
  const DirectoryInfo = path => info(resolve(path,true),true,path);
  const FileInfo = path => info(resolve(path),false,path);
  const FileMode = Object.freeze({CreateNew:1,Create:2,Open:3,OpenOrCreate:4,Truncate:5,Append:6});
  const FileAccess = Object.freeze({Read:1,Write:2,ReadWrite:3});
  const FileShare = Object.freeze({None:0,Read:1,Write:2,ReadWrite:3,Delete:4,Inheritable:16});
  const options = new WeakSet();
  function valid(key,value) {
    if (Number.isInteger(value)) {
      if (key==='Mode' && value>=FileMode.CreateNew && value<=FileMode.Append) return value;
      if (key==='Access' && value>=FileAccess.Read && value<=FileAccess.ReadWrite) return value;
      const flags = FileShare.ReadWrite | FileShare.Delete | FileShare.Inheritable;
      if (key==='Share' && (value & flags)===value) return value;
    }
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid file '+key));
  }
  function FileStreamOptions() {
    const result = {};
    for (let [key,value] of Object.entries({Mode:FileMode.Open,Access:FileAccess.Read,Share:FileShare.Read})) {
      Object.defineProperty(result,key,{enumerable:true,get:()=>value,set:n=>{ value=valid(key,n); }});
    }
    options.add(result);
    tag?.(result,'FileStreamOptions','System.IO.FileStreamOptions');
    return Object.freeze(result);
  }
  function FileStream(path,mode,access,share=FileShare.Read) {
    if (arguments.length<2 || arguments.length>4)
      throw new TypeError('Expected path, file mode, optional access and share');
    if (arguments.length===2 && options.has(mode))
      return FileStream(path,mode.Mode,mode.Access,mode.Share);
    if (arguments.length===2) access = mode===FileMode.Append ? FileAccess.Write : FileAccess.ReadWrite;
    valid('Mode',mode);
    valid('Access',access);
    // Sharing flags are validated but never acquire platform handles. Readers
    // hold snapshots and writers detect replacement when publishing changes.
    valid('Share',share);
    if (mode===FileMode.Open && access===FileAccess.Read) return openRead(resolve(path,true));
    const full = mutableFile(path);
    const append = mode===FileMode.Append;
    if (append && access!==FileAccess.Write ||
        access===FileAccess.Read && mode!==FileMode.OpenOrCreate)
      throw new Thrown(makeException('ArgumentException','Incompatible file mode and access.'));
    const exists = files.has(full);
    if (exists && mode===FileMode.CreateNew)
      throw new Thrown(makeException('IOException','Virtual file already exists.'));
    if (!exists && (mode===FileMode.Open || mode===FileMode.Truncate)) {
      directory(full.slice(0,full.lastIndexOf('/')) || '/');
      throw new Thrown(makeException('FileNotFoundException','Virtual file not found.'));
    }
    let bytes;
    if (!exists || mode===FileMode.Create || mode===FileMode.Truncate) {
      bytes = new Uint8Array();
      writeBytes(full,bytes);
    } else bytes = fileBytes(full);
    return access===FileAccess.Read ? openVirtualFile(full,bytes)
      : writableHandle(full,bytes,access===FileAccess.ReadWrite,append);
  }
  function openWriterOptions(path,settings) {
    if (!options.has(settings) || settings.Access===FileAccess.Read)
      throw new Thrown(makeException('ArgumentException','Expected local file options with write access.'));
    return FileStream(path,settings);
  }
  context.attachArchive?.({File,Path,Directory,mutableFile,
    read:path=>fileBytes(resolve(path)),
    write:(path,bytes)=>writeBytes(mutableFile(path),bytes)});
  return {File,Path,Directory,DirectoryInfo,FileInfo,FileAttributes,SearchOption,FileStream,FileAccess,FileMode,
    FileShare,FileStreamOptions,openWriterOptions,openText};
}
