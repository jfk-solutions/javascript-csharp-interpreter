import {changes} from './changes.js';
import {virtualPath} from './virtual-path.js';

// Per-session state. Providers see only detached snapshots, never CLR maps.
// No automatic commit on disposal, and no retry of side effects on failure.
export async function mountSession(provider,captureFiles) {
  async function load() {
    const entries = captureFiles(await provider.load(),true);
    if (!entries) throw new TypeError('Expected filesystem entries');
    for (const [path] of entries) virtualPath(path,true);
    return entries;
  }
  const virtualFiles = await load();
  let snapshot, previous, replace, dispatch, busy = false;
  const fileMount = {
    attach(read,signal,reload,notify) {
      snapshot = read;
      replace = reload;
      dispatch = notify;
      previous = read();
      signal.addEventListener('abort',()=>{ snapshot = previous = replace = dispatch = undefined; },{once:true});
    },
    canWrite:path=>!provider.canWrite || provider.canWrite(path) === true,
    readFile:provider.readFile?.bind(provider)
  };
  async function flush() {
    if (!snapshot) throw new Error('Instance disposed');
    if (busy) throw new Error('A filesystem flush is already in progress');
    busy = true;
    try {
      const current = snapshot();
      const batch = changes(previous,current);
      const count = batch.length;
      if (count) {
        if (!provider.commit || provider.writable === false) throw new Error('Read-only provider');
        provider.validate?.(batch);
        await provider.commit(batch);
        if (snapshot) previous = current;
      }
      return count;
    } finally { busy = false; }
  }
  function ensureClean() {
    if (!snapshot) throw new Error('Instance disposed');
    if (changes(previous,snapshot(),'count')) throw new Error('Flush pending changes before refreshing files');
  }
  async function refreshFiles({notify=false}={}) {
    if (typeof notify!=='boolean') throw new TypeError('Expected boolean notify');
    if (busy) throw new Error('A filesystem operation is already in progress');
    busy = true;
    try {
      ensureClean();
      const entries = await load();
      // Another entry may have edited the tree while the host was reading.
      ensureClean();
      replace(entries);
      const current = snapshot();
      const diff = changes(previous,current,notify?'events':'count');
      // Handlers can write files or throw. Never replay a delivered update
      // and never mark a handler's own edits as already persisted.
      previous = current;
      if (!notify) return diff;
      if (diff.length) dispatch(diff);
      return diff.length;
    } finally { busy = false; }
  }
  return {options:{virtualFiles,fileMount},flush,refreshFiles};
}
