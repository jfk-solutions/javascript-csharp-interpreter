import {getInvocationList,multicast} from './operators.js';
import {replaceCell} from './bindings.js';

// Field-like events live in ordinary delegate slots. Track the subscribing
// entry separately from the receiver of each callback and the event source.
export function fieldEvents(entrySignal) {
  const origins = new WeakMap(), subscriptions = new WeakMap();
  function watch(signal) {
    let listeners = subscriptions.get(signal);
    if (!listeners) {
      subscriptions.set(signal,listeners = new Set());
      signal.addEventListener('abort',()=>{
        for (const drop of listeners) drop();
        listeners.clear();
      },{once:true});
    }
    return listeners;
  }

  function attach(storage,publisher) {
    const raw = {set:storage.set};
    let entries = [], watched = new Set();
    function live({owner,origin}) {
      return !publisher?.aborted && !owner.aborted && !origin?.aborted;
    }
    function drop() {
      publish(entries.filter(live));
    }
    function publish(next) {
      const signals = new Set();
      if (next.length && publisher) signals.add(publisher);
      for (const {owner,origin} of next) {
        signals.add(owner);
        if (origin) signals.add(origin);
      }
      for (const signal of watched) if (!signals.has(signal)) subscriptions.get(signal).delete(drop);
      for (const signal of signals) if (!watched.has(signal)) watch(signal).add(drop);
      watched = signals;
      entries = next;
      // Take an invocation snapshot as for ordinary delegates. If a callback
      // disposes a sibling during dispatch, skip that sibling immediately.
      const value = multicast(next.map(item=>item.fn),i=>live(next[i]));
      replaceCell(raw,value);
    }
    function additions(fns,owner) {
      const next = fns.map(fn=>({fn,owner,origin:origins.get(fn)}));
      if (!next.every(live)) throw new Error('Instance disposed');
      return next;
    }
    storage.set = (fn,type)=>{
      const previous = storage.get();
      raw.set(fn,type);
      const value = storage.get();
      try {
        publish(value==null ? [] : additions(getInvocationList(value),entrySignal()));
      } catch (error) {
        replaceCell(raw,previous);
        throw error;
      }
    };
    storage.event = (op,fn)=>{
      if (fn==null) return;
      if (typeof fn!=='function') throw new TypeError('Expected event handler');
      const owner = entrySignal(), handlers = getInvocationList(fn);
      if (op==='+=') {
        if (entries.length+handlers.length>10000) throw new RangeError('Delegate limit');
        publish(entries.concat(additions(handlers,owner)));
      } else {
        // Remove the last matching sequence belonging to this subscriber.
        for (let i=entries.length-handlers.length;i>=0;i--) {
          if (handlers.every((f,j)=>entries[i+j].owner===owner && entries[i+j].fn===f)) {
            publish(entries.slice(0,i).concat(entries.slice(i+handlers.length)));
            break;
          }
        }
      }
    };
  }
  attach.bind = fn=>origins.set(fn,entrySignal());
  return attach;
}
