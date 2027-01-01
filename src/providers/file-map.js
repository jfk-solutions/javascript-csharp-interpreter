import {captureFileData} from '../clr/virtual-file-data.js';
import {virtualPath} from './virtual-path.js';

const limit = 1048576;
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const typeOf = Object.getOwnPropertyDescriptor(typedArray,Symbol.toStringTag).get;
const byteLength = Object.getOwnPropertyDescriptor(typedArray,'byteLength').get;

function dataAt(object,key) {
  const field = Object.getOwnPropertyDescriptor(object,key);
  if (field && !Object.hasOwn(field,'value')) throw new TypeError('Expected provider data, not an accessor');
  return field?.value;
}

function copyBytes(value) {
  if (typeOf.call(value)!=='Uint8Array') throw new TypeError('Expected Uint8Array file data');
  if (byteLength.call(value)>limit) throw new RangeError('Virtual file too large');
  return new Uint8Array(value);
}

// Capture the whole batch before the first asynchronous database operation.
export function captureChanges(changes) {
  if (!Array.isArray(changes)) throw new TypeError('Expected an array of file changes');
  if (changes.length>200000) throw new RangeError('Provider change limit');
  const result = [];
  let total = 0;
  for (let i=0;i<changes.length;i++) {
    const change = dataAt(changes,i);
    const kind = dataAt(change,'kind'), path = virtualPath(dataAt(change,'path'));
    if (kind==='write') {
      const data = copyBytes(dataAt(change,'data'));
      if ((total += data.length)>16*limit) throw new RangeError('Virtual write limit');
      result.push({kind,path,data});
    } else if (kind==='delete' || kind==='mkdir' || kind==='rmdir') result.push({kind,path});
    else throw new TypeError('Invalid file change kind');
  }
  return result;
}

const parent = key=>key.slice(0,key.lastIndexOf('/',key.length-2)+1);

// The root is implicit. Preserve all other directories, even after deleting
// their last child. Counts avoid scanning the whole tree for each rmdir.
function editor(base) {
  const entries = new Map(base), counts = new Map();
  let size = 1;
  function count(key,delta) {
    const dir = parent(key);
    counts.set(dir,(counts.get(dir) ?? 0)+delta);
    size += delta*(key.length-(key.endsWith('/') ? 1 : 0));
  }
  for (const key of entries.keys()) count(key,1);
  function put(key,data,replace=false) {
    if (key==='/') return;
    const dir = key.endsWith('/');
    if (entries.has(key)) {
      if (dir) return;
      if (!replace) throw new Error('Duplicate virtual file: '+key);
    } else {
      if (entries.has(dir ? key.slice(0,-1) : key+'/')) throw new Error('File and directory conflict: '+key);
      put(parent(key));
      count(key,1);
      if (entries.size>=99999 || size>16*limit) throw new RangeError('Virtual file index limit');
    }
    entries.set(key,data);
  }
  function remove(path,dir) {
    const key = dir ? path+'/' : path;
    if (entries.has(dir ? path : path+'/')) throw new Error('Wrong file or directory kind: '+path);
    if (dir && counts.get(key)) throw new Error('Directory is not empty: '+path);
    if (entries.delete(key)) count(key,-1);
  }
  return {entries,put,remove};
}

export function fileMap(source) {
  const {entries,put} = editor();
  let length = 0;
  for (const entry of source) {
    if (++length>100000) throw new RangeError('Virtual file index limit');
    if (!Array.isArray(entry) || entry.length<1 || entry.length>2)
      throw new TypeError('Expected [path, data?] file entry');
    const path = virtualPath(dataAt(entry,0),true);
    const value = dataAt(entry,1);
    if (path.endsWith('/') && value!==undefined) throw new TypeError('Unexpected directory data');
    if (typeof value==='string' && value.length>limit) throw new RangeError('Virtual file too large');
    put(path,typeOf.call(value)==='Uint8Array' ? copyBytes(value) : captureFileData(value));
  }
  return entries;
}

export function applyChanges(base,changes) {
  const {entries,put,remove} = editor(base);
  for (const {kind,path,data} of changes) {
    if (kind==='write') put(path,data,true);
    else if (kind==='mkdir') put(path+'/');
    else remove(path,kind==='rmdir');
  }
  return entries;
}
