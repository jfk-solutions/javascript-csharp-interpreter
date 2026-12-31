import { collections } from './collections.js';
import { method } from './sequence.js';
import { queueOperations } from './queue.js';
import { isReference } from '../runtime/references.js';
import { typeArguments } from '../runtime/types.js';

// Each operation executes synchronously on the interpreter thread. There is
// no waiting, cross-worker state, or blocking take operation.
export function concurrent(context) {
  const { defaultValue = () => null } = context;
  const generic = collections(context);
  const dictionaries = new WeakSet(), queues = queueOperations(context);

  function ConcurrentDictionary(...args) {
    const map = generic.classes.Dictionary(...args);
    dictionaries.add(map);
    return map;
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
    return queues.member(value, key, options);
  }
  return {
    collectionTargets:['ConcurrentQueue','ConcurrentDictionary','BlockingCollection'],
    classes: {
      ConcurrentDictionary,
      ConcurrentQueue: source => queues.create(source, 'concurrent'),
      BlockingCollection: (...args) => {
        if (args.length) throw new TypeError('Only unbounded BlockingCollection is supported');
        return queues.create(undefined, 'blocking');
      }
    },
    member
  };
}
