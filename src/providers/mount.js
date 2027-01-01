import {virtualPath} from './virtual-path.js';
import {captureChanges,fileMap} from './file-map.js';

const fileLimit = 1048576;
const totalLimit = 16*fileLimit;
const indexLimit = 100000;

function field(object,key) {
  if (!object || typeof object !== 'object') throw new TypeError('Expected provider record');
  const descriptor = Object.getOwnPropertyDescriptor(object,key);
  if (!descriptor || !Object.hasOwn(descriptor,'value')) throw new TypeError('Expected provider data property');
  return descriptor.value;
}

function writable(provider) {
  return provider.writable !== false && typeof provider.commit === 'function';
}

// Each child sees its own absolute virtual paths. Never normalize an input
// before routing it: a malformed path must not cross a mount boundary.
export class MountFileSystem {
  #mounts = new Map();

  constructor(mounts) {
    if (!mounts || typeof mounts !== 'object' ||
        ![null,Object.prototype].includes(Object.getPrototypeOf(mounts)))
      throw new TypeError('Expected a mount record');
    const prefixes = [];
    let length = 0;
    for (const root of Reflect.ownKeys(mounts)) {
      virtualPath(root,root === '/');
      const provider = field(mounts,root);
      if (!provider || typeof provider.load !== 'function')
        throw new TypeError('Expected a file system provider');
      length += root.length;
      if (length > totalLimit || prefixes.length >= indexLimit) throw new RangeError('Mount index limit exceeded');
      this.#mounts.set(root,provider);
      prefixes.push(root === '/' ? root : root+'/');
    }
    if ([...this.#mounts.values()].some(provider=>typeof provider.readFile === 'function')) {
      this.readFile = async (path,signal)=>{
        const route = this.#resolve(virtualPath(path));
        return route?.provider.readFile?.(route.local,signal);
      };
    }
    prefixes.sort();
    for (let i=1;i<prefixes.length;i++)
      if (prefixes[i].startsWith(prefixes[i-1])) throw new TypeError('Overlapping mount paths');
  }

  get writable() {
    for (const provider of this.#mounts.values()) if (writable(provider)) return true;
    return false;
  }

  #resolve(path) {
    if (this.#mounts.has('/')) return {root:'/',provider:this.#mounts.get('/'),local:path};
    for (let i=path.indexOf('/',1);i>=0;i=path.indexOf('/',i+1)) {
      const root = path.slice(0,i);
      const provider = this.#mounts.get(root);
      if (provider) return {root,provider,local:path.slice(i)};
    }
  }

  canWrite(path) {
    try { virtualPath(path); }
    catch { return false; }
    const route = this.#resolve(path);
    return !!route && writable(route.provider) && (route.provider.canWrite?.(route.local) ?? true);
  }

  async load() {
    const entries = [];
    let length = 0;
    function append(path,data) {
      length += path.length;
      if (length > totalLimit || entries.length >= indexLimit) throw new RangeError('Mount index limit exceeded');
      entries.push([path,data]);
    }
    for (const [root,provider] of this.#mounts) {
      const prefix = root === '/' ? '' : root;
      if (prefix) append(prefix+'/');
      for (const [local,data] of fileMap(await provider.load())) append(prefix+local,data);
    }
    // This also validates the combined paths and adds parent directories.
    return Array.from(fileMap(entries));
  }

  #prepare(changes) {
    const groups = new Map();
    let length = 0;
    for (const change of captureChanges(changes)) {
      const {path} = change;
      length += path.length;
      if (length > totalLimit) throw new RangeError('Mount change path limit exceeded');
      const route = this.#resolve(path);
      if (!route) throw new Error('Change outside a mounted directory');
      const {provider,root,local} = route;
      if (!writable(provider)) throw new Error('Mount is read-only');
      if (provider.canWrite && !provider.canWrite(local)) throw new Error('Mount path is not writable');
      if (!groups.has(root)) groups.set(root,{provider,batch:[]});
      groups.get(root).batch.push(Object.freeze({...change,path:local}));
    }
    // Finish routing and preflight all participating providers before any
    // publish. An I/O failure during publication cannot be rolled back here.
    for (const {provider,batch} of groups.values()) provider.validate?.(batch);
    return groups;
  }

  validate(changes) {
    this.#prepare(changes);
  }

  async commit(changes) {
    for (const {provider,batch} of this.#prepare(changes).values()) await provider.commit(batch);
  }
}
