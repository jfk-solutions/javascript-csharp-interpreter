import { deferred, integer, iterate, method, read } from './sequence.js';
import { isReference } from '../runtime/references.js';
import { typeArguments } from '../runtime/types.js';
import { Thrown } from '../runtime/errors.js';

// Each module owns its queue instances. Enqueue and retrieval are boundaries
// for value-type copies, whereas enumeration must not consume the queue.
export function queueOperations({ tick, copyValue = v => v, defaultValue = () => null }) {
  const queues = new WeakMap();
  function create(source, mode = 'generic') {
    if (mode === 'generic' && typeof source === 'number') {
      integer(source);
      source = undefined;
    }
    const values = source == null ? [] : Array.from(iterate(source, tick), item => copyValue(item));
    const state = { values, head: 0, mode };
    const sequence = deferred(function* () {
      const current = state.values, end = current.length;
      for (let i = state.head; i < end; i++) {
        tick();
        yield copyValue(current[i]);
      }
    });
    queues.set(sequence, state);
    return sequence;
  }

  function member(value, key, options = {}) {
    const state = queues.get(value);
    if (!state) return;
    const {mode} = state;
    const empty = () => state.head === state.values.length;
    const type = typeArguments(options.receiverType ?? '')[0];
    if (key === 'Count' && !options.call) return read(state.values.length - state.head);
    function enqueue(item) {
      state.values.push(copyValue(item));
    }
    function take(remove) {
      if (empty()) throw new Thrown({Name:'InvalidOperationException', Message:'Queue is empty'});
      const item = copyValue(state.values[state.head], type);
      if (remove && ++state.head * 2 >= state.values.length) {
        state.values = state.values.slice(state.head);
        state.head = 0;
      }
      return item;
    }
    function tryTake(output, remove) {
      if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
      const available = !empty();
      output.set(available ? take(remove) : defaultValue(type));
      return available;
    }
    if (mode === 'blocking') return method({
      Add: enqueue,
      TryTake: output => tryTake(output, true)
    }, key);
    if (mode === 'generic' && key === 'Dequeue') return read(() => take(true));
    if (mode === 'generic' && key === 'Peek') return read(() => take(false));
    return method({
      Enqueue: enqueue,
      TryDequeue: output => tryTake(output, true),
      TryPeek: output => tryTake(output, false),
      ToArray: () => Array.from(iterate(value, tick)),
      Clear() { state.head = 0; state.values = []; }
    }, key);
  }
  return {create, member};
}
