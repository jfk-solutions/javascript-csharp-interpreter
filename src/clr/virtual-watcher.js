import {hostEvent} from '../runtime/host.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {matches} from './file-search.js';

export const WatcherChangeTypes = Object.freeze({Created:1,Deleted:2,Changed:4,Renamed:8,All:15});

// One subscription set per mounted tree. Deliver after the write commits,
// inside the writer's invocation budget. No polling, timers or OS handles.
export function virtualWatchers({tick=()=>{},signal,entrySignal,tag,run}) {
  const active = new Set();
  const owners = new WeakMap();
  signal?.addEventListener('abort',()=>active.clear(),{once:true});
  // Only enabled watchers need a strong reference. A disabled watcher kept
  // in a static field still checks its original owner's signal on restart.
  function track(owner,watcher) {
    if (!owner || owner===signal) return;
    let watchers = owners.get(owner);
    if (!watchers) {
      owners.set(owner,watchers=new Set());
      owner.addEventListener('abort',()=>{
        for (const item of watchers) item.Dispose();
      },{once:true});
    }
    watchers.add(watcher);
  }
  function notify(full,kind,old) {
    if (!active.size) return;
    const leaf = full.slice(full.lastIndexOf('/')+1);
    for (const watcher of [...active]) {
      tick();
      if (active.has(watcher)) watcher(full,leaf,kind,old);
    }
  }
  function factory(Path,Directory) {
    return function FileSystemWatcher(...args) {
      if (args.length>2) throw new TypeError('Expected optional path and filter');
      const owner = entrySignal?.();
      let disposed = false, path = '', prefix, filter = '*', nested = false;
      const listeners = {Changed:new Set(),Created:new Set(),Deleted:new Set(),Renamed:new Set()};
      function ensure() {
        if (disposed || signal?.aborted || owner?.aborted)
          throw new Thrown(makeException('ObjectDisposedException','FileSystemWatcher disposed.'));
      }
      function subscribe(kind) {
        return hostEvent(fn=>{
          ensure();
          const handler = {fn};
          listeners[kind].add(handler);
          return ()=>listeners[kind].delete(handler);
        });
      }
      function inside(full) {
        return full.startsWith(prefix) && (nested || !full.includes('/',prefix.length));
      }
      function receive(full,leaf,kind,old) {
        const to = inside(full), from = old && inside(old);
        if (!to && !from) return;
        if (from && !to) {
          kind = 'Deleted';
          full = old;
          leaf = full.slice(full.lastIndexOf('/')+1);
        } else if (old && !from) kind = 'Created';
        const subscriptions = listeners[kind];
        if (!subscriptions.size) return;
        const name = full.slice(prefix.length);
        const renamed = kind==='Renamed';
        if (!matches(leaf,filter,tick) && !(renamed && matches(old.slice(old.lastIndexOf('/')+1),filter,tick))) return;
        const event = Object.freeze({ChangeType:WatcherChangeTypes[kind],FullPath:full,Name:name,
          ...(renamed && {OldFullPath:old,OldName:old.slice(prefix.length)})});
        tag?.(event,...(renamed ? ['RenamedEventArgs','System.IO.RenamedEventArgs'] : []),
          'FileSystemEventArgs','System.IO.FileSystemEventArgs','EventArgs','System.EventArgs');
        for (const handler of [...subscriptions]) {
          if (!active.has(receive)) break;
          tick();
          if (subscriptions.has(handler)) handler.fn(watcher,event);
        }
      }
      const watcher = Object.freeze({
        Created:subscribe('Created'),Changed:subscribe('Changed'),
        Deleted:subscribe('Deleted'),Renamed:subscribe('Renamed'),
        get Path() { return path; },
        set Path(value) {
          ensure();
          if (typeof value !== 'string' || !Directory.Exists(value))
            throw new Thrown(makeException('ArgumentException','Expected a mounted virtual directory.'));
          const full = Path.GetFullPath(value);
          prefix = full==='/' ? '/' : full+'/';
          path = value;
        },
        get Filter() { return filter; },
        set Filter(value) {
          ensure();
          if (value!=null && (typeof value!=='string' || value.length>1048576 || /[\\/\0]/.test(value)))
            throw new Thrown(makeException('ArgumentException','Expected a file name pattern.'));
          filter = value || '*';
        },
        get IncludeSubdirectories() { return nested; },
        set IncludeSubdirectories(value) {
          ensure();
          if (typeof value!=='boolean') throw new TypeError('Expected Boolean');
          nested = value;
        },
        get EnableRaisingEvents() { return active.has(receive); },
        set EnableRaisingEvents(value) {
          ensure();
          if (typeof value!=='boolean') throw new TypeError('Expected Boolean');
          if (!value) {
            active.delete(receive);
            owners.get(owner)?.delete(watcher);
            return;
          }
          if (!prefix) throw new Thrown(makeException('ArgumentException','Watcher path is required.'));
          if (!active.has(receive) && active.size>=1024) throw new RangeError('File watcher limit');
          track(owner,watcher);
          active.add(receive);
        },
        Dispose() {
          disposed = true;
          active.delete(receive);
          owners.get(owner)?.delete(watcher);
          for (const group of Object.values(listeners)) group.clear();
        }
      });
      if (args.length) watcher.Path = args[0];
      if (args.length===2) watcher.Filter = args[1];
      return watcher;
    };
  }
  // A refresh enters from the host. Share one step budget across the batch.
  function notifyBatch(events) {
    if (!active.size) return;
    run(()=>{
      for (const {path,kind} of events) {
        if (!active.size) break;
        tick();
        notify(path,kind);
      }
    });
  }
  return {factory,notify,notifyBatch};
}
