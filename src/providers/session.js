import {changes} from './changes.js';
import {virtualPath} from './virtual-path.js';

// Per-session state. Providers see only detached snapshots, never CLR maps.
// No automatic commit on disposal, and no retry of side effects on failure.
export async function mountSession(provider,captureFiles) {
  const virtualFiles = captureFiles(await provider.load(),true);
  if (!virtualFiles) throw new TypeError('Expected filesystem entries');
  for (const [path] of virtualFiles) virtualPath(path,true);
  let snapshot, previous, busy = false;
  const fileMount = {
    attach(read,signal) {
      snapshot = read;
      previous = read();
      signal.addEventListener('abort',()=>{ snapshot = previous = undefined; },{once:true});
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
  return {options:{virtualFiles,fileMount},flush};
}
