// Providers receive absolute, virtual paths. Do not repair or resolve a
// malformed path: only an exact entry from the host's allowlist may be used.
const fileLimit = 1024 * 1024;
const totalLimit = 16 * fileLimit;
const indexLimit = 100000;
const invalidChars = /[<>:"\\|?*\p{Cc}\p{Cs}]/u;
const device = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/i;

export function filePaths(paths) {
  if (typeof paths==='string') throw new TypeError('Expected an iterable of provider file paths');
  const entries = [], root = new Map();
  let size = 1, nodes = 1;
  for (const path of paths) {
    if (typeof path!=='string' || path[0]!=='/') throw new TypeError('Invalid provider file path');
    if (path.length>4096) throw new RangeError('Provider file path length limit exceeded');
    const parts = path.slice(1).split('/');
    if (parts.length>256) throw new RangeError('Provider file path depth limit exceeded');
    let directory = root, length = 0;
    for (const [i,part] of parts.entries()) {
      if (!part || part.length>255 || /[ .]$/.test(part) || invalidChars.test(part) || device.test(part) ||
          part.normalize('NFC')!==part)
        throw new TypeError('Invalid provider file path component');
      length += 1+part.length;
      const key = part.toLowerCase().toUpperCase().normalize('NFC');
      const file = i===parts.length-1;
      let node = directory.get(key);
      if (node) {
        if (file || !node.children || node.name!==part)
          throw new TypeError('Duplicate provider file path or conflicting directory');
      } else {
        size += length;
        if (++nodes>indexLimit || size>totalLimit) throw new RangeError('Provider file index limit exceeded');
        node = {name:part, children:file ? null : new Map()};
        directory.set(key,node);
      }
      directory = node.children;
    }
    entries.push(path);
  }
  return Object.freeze(entries);
}

function own(object,key) {
  if (!object || typeof object!=='object') throw new TypeError('Invalid provider change');
  return Object.getOwnPropertyDescriptor(object,key)?.value;
}

// Use typed-array intrinsics rather than caller-supplied length, iterator
// or slice methods. This also supports Uint8Array values from another realm.
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const typeOf = Object.getOwnPropertyDescriptor(typedArray,Symbol.toStringTag).get;
const byteLength = Object.getOwnPropertyDescriptor(typedArray,'byteLength').get;

export function prepareWrites(paths,writable,changes) {
  if (!Array.isArray(changes)) throw new TypeError('Expected an array of provider changes');
  const count = own(changes,'length');
  if (!Number.isSafeInteger(count) || count<0 || count>indexLimit)
    throw new RangeError('Provider change limit exceeded');
  if (!count) return [];
  if (writable!==true) throw new Error('Provider is read-only');
  const remaining = new Set(paths), writes = [];
  let total = 0;
  for (let i=0;i<count;i++) {
    const change = own(changes,i);
    if (own(change,'kind')!=='write') throw new TypeError('Provider accepts only write changes');
    const path = own(change,'path');
    if (!remaining.delete(path)) throw new Error('Provider path is not authorized or is duplicated');
    const data = own(change,'data');
    if (typeOf.call(data)!=='Uint8Array') throw new TypeError('Expected Uint8Array provider file data');
    const length = byteLength.call(data);
    total += length;
    if (length>fileLimit || total>totalLimit) throw new RangeError('Provider file size limit exceeded');
    const copy = new Uint8Array(length);
    copy.set(data);
    writes.push({path,data:copy});
  }
  return writes;
}
