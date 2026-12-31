// Optional host globals. Paths are case-sensitive, use "/" on output and
// resolve against one virtual root. Nothing here accesses the host filesystem.
export function virtualFiles(entries) {
  const files = new Map(), directories = new Map();
  const limit = 1048576;
  function pathText(value) {
    if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('Expected a virtual path');
    if (value.length > limit) throw new RangeError('Virtual path too long');
    return value.replaceAll('\\','/');
  }
  function resolve(value) {
    const parts = [];
    for (const part of pathText(value).split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) throw new RangeError('Path leaves virtual root');
        parts.pop();
      } else parts.push(part);
    }
    return '/' + parts.join('/');
  }
  function directory(path) {
    const result = directories.get(path);
    if (!result) throw new Error('Virtual directory not found');
    return result;
  }
  function createDirectory(path) {
    directories.set(path,{files:[],directories:[]});
  }
  createDirectory('/');
  for (const [raw,text] of entries) {
    if (typeof text !== 'string') throw new TypeError('Expected file text');
    if (text.length > limit) throw new RangeError('Virtual file too large');
    const path = resolve(raw);
    if (directories.has(path) || files.has(path)) throw new Error('Duplicate virtual path');
    const parts = path.slice(1).split('/');
    let parent = '/';
    for (let i=0;i<parts.length-1;i++) {
      const child = parent === '/' ? '/' + parts[i] : parent + '/' + parts[i];
      if (files.has(child)) throw new Error('Virtual file used as directory');
      if (!directories.has(child)) {
        directory(parent).directories.push(child);
        createDirectory(child);
      }
      parent = child;
    }
    directory(parent).files.push(path);
    files.set(path,text);
  }
  function exists(store,path) {
    if (!path || typeof path !== 'string') return false;
    try { return store.has(resolve(path)); }
    catch { return false; }
  }
  function children(path,key,...extra) {
    if (extra.length) throw new TypeError('Only immediate directory listings are supported');
    return directory(resolve(path))[key].slice();
  }
  function fileName(value) {
    const path = pathText(value);
    return path.slice(path.lastIndexOf('/') + 1);
  }
  const File = Object.freeze({
    Exists: path => exists(files,path),
    ReadAllText(path) {
      const key = resolve(path);
      if (!files.has(key)) throw new Error('Virtual file not found');
      return files.get(key);
    }
  });
  const Directory = Object.freeze({
    Exists: path => exists(directories,path),
    GetFiles: (path,...extra) => children(path,'files',...extra),
    GetDirectories: (path,...extra) => children(path,'directories',...extra)
  });
  const Path = Object.freeze({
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
  return {File,Path,Directory};
}
