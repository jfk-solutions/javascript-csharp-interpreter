import { collections } from './collections.js';
import { deferred, iterate, method, read } from './sequence.js';
import { isReference } from '../runtime/references.js';
import { typeArguments } from '../runtime/types.js';

// Each operation executes synchronously on the interpreter thread. There is
// no waiting, cross-worker state, or blocking take operation.
export function concurrent(context) {
  const { tick, defaultValue = () => null } = context;
  const generic = collections(context);
  const dictionaries = new WeakSet(), queues = new WeakMap();

  function ConcurrentDictionary(...args) {
    const map = generic.classes.Dictionary(...args);
    dictionaries.add(map);
    return map;
  }

  function queue(source, blocking) {
    const state = { values: source == null ? [] : Array.from(iterate(source, tick)), head: 0, blocking };
    const sequence = deferred(function* () {
      const end = state.values.length;
      const values = state.values;
      for (let i = state.head; i < end; i++) {
        tick();
        yield values[i];
      }
    });
    queues.set(sequence, state);
    return sequence;
  }

  function checkOut(output) {
    if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
  }

  function member(value, key, options = {}) {
    if (dictionaries.has(value)) {
      return method({
        TryAdd(k, item) {
          if (value.has(k)) return false;
          value.set(k, item);
          return true;
        },
        TryRemove(k, output) {
          checkOut(output);
          const exists = value.has(k);
          const item = exists ? value.get(k) : defaultValue(typeArguments(options.receiverType ?? '')[1]);
          if (exists) value.delete(k);
          output.set(item);
          return exists;
        }
      }, key) ?? generic.member(value, key, options);
    }
    const state = queues.get(value);
    if (!state) return;
    if (key === 'Count' && !options.call) return read(state.values.length - state.head);
    if (key === (state.blocking ? 'Add' : 'Enqueue')) return read(item => { state.values.push(item); });
    if (key === (state.blocking ? 'TryTake' : 'TryDequeue')) return read(output => {
      checkOut(output);
      if (state.head === state.values.length) {
        output.set(defaultValue(typeArguments(options.receiverType ?? '')[0]));
        return false;
      }
      const item = state.values[state.head++];
      if (state.head * 2 >= state.values.length) {
        state.values = state.values.slice(state.head);
        state.head = 0;
      }
      output.set(item);
      return true;
    });
  }
  return {
    classes: {
      ConcurrentDictionary,
      ConcurrentQueue: source => queue(source, false),
      BlockingCollection: (...args) => {
        if (args.length) throw new TypeError('Only unbounded BlockingCollection is supported');
        return queue(undefined, true);
      }
    },
    member
  };
}
