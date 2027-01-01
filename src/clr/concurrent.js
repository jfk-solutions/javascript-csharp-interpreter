import { collections } from './collections.js';
import { read } from './sequence.js';
import { queueOperations } from './queue.js';
import { isReference } from '../runtime/references.js';
import { hostCall, withCallContext } from '../runtime/host.js';

// Each operation executes synchronously on the interpreter thread. There is
// no waiting, cross-worker state, or blocking take operation.
export function concurrent(context) {
  const generic = collections(context);
  const dictionaries = new WeakSet(), queues = queueOperations(context);

  function ConcurrentDictionary(...args) {
    const map = generic.classes.Dictionary(...args);
    dictionaries.add(map);
    return map;
  }

  function member(value, key, options = {}) {
    if (dictionaries.has(value)) {
      if (key !== 'TryRemove') return generic.member(value,key,options);
      // Reuse the generic dictionary's typed Remove(key, out value) path.
      // Validate the out argument before it can select Remove(key) instead.
      const remove = generic.member(value,'Remove',options).get();
      function invoke(result,hints,k,output) {
        if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
        const args = [k,output];
        Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints});
        return hostCall(remove,args,undefined,result);
      }
      return read(withCallContext((...args)=>invoke({},[],...args),invoke));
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
    index:(value,key,hint)=>dictionaries.has(value) ? generic.index(value,key,hint) : undefined,
    member
  };
}
