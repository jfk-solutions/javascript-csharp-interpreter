import {hostEvent} from '../runtime/host.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {matches} from './file-search.js';

export const WatcherChangeTypes = Object.freeze({Created:1,Deleted:2,Changed:4,Renamed:8,All:15});

// One subscription set per mounted tree. Deliver after the write commits,
// inside the writer's invocation budget. No polling, timers or OS handles.
export function virtualWatchers({tick=()=>{},signal,tag}) {
  const active = new Set();
  signal?.addEventListener('abort',()=>active.clear(),{once:true});
  function notify(full,kind) {
    if (!active.size) return;
    const leaf = full.slice(full.lastIndexOf('/')+1);
    for (const watcher of [...active]) {
      tick();
      if (active.has(watcher)) watcher(full,leaf,kind);
    }
  }
  function factory(Path,Directory) {
    return function FileSystemWatcher(...args) {
      if (args.length>2) throw new TypeError('Expected optional path and filter');
      let disposed = false, path = '', prefix, filter = '*', nested = false;
      const listeners = {Changed:new Set(),Created:new Set()};
      function ensure() {
        if (disposed || signal?.aborted)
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
      function receive(full,leaf,kind) {
        const subscriptions = listeners[kind];
        if (!subscriptions.size || !full.startsWith(prefix)) return;
        const name = full.slice(prefix.length);
        if (!nested && name.includes('/') || !matches(leaf,filter,tick)) return;
        const event = Object.freeze({ChangeType:WatcherChangeTypes[kind],FullPath:full,Name:name});
        tag?.(event,'FileSystemEventArgs','System.IO.FileSystemEventArgs','EventArgs','System.EventArgs');
        for (const handler of [...subscriptions]) {
          if (!active.has(receive)) break;
          tick();
          if (subscriptions.has(handler)) handler.fn(watcher,event);
        }
      }
      const watcher = Object.freeze({
        Created:subscribe('Created'),Changed:subscribe('Changed'),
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
          if (!value) { active.delete(receive); return; }
          if (!prefix) throw new Thrown(makeException('ArgumentException','Watcher path is required.'));
          if (!active.has(receive) && active.size>=1024) throw new RangeError('File watcher limit');
          active.add(receive);
        },
        Dispose() {
          disposed = true;
          active.delete(receive);
          listeners.Created.clear();
          listeners.Changed.clear();
        }
      });
      if (args.length) watcher.Path = args[0];
      if (args.length===2) watcher.Filter = args[1];
      return watcher;
    };
  }
  return {factory,notify};
}
