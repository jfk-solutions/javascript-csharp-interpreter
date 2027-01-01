import { deferred, integer, iterate, method, read, typedEnumerables } from './sequence.js';
import { inferOutType, isReference } from '../runtime/references.js';
import { simple, typeArguments } from '../runtime/types.js';
import { boxedAt, markBox } from '../runtime/boxing.js';
import { withCallContext } from '../runtime/host.js';
import { Thrown } from '../runtime/errors.js';

// Each module owns its queue instances. Enqueue and retrieval are boundaries
// for value-type copies, whereas enumeration must not consume the queue.
export function queueOperations({ tick, copyValue = v => v, defaultValue = () => null, isType }) {
  const queues = new WeakMap();
  function create(source, mode = 'generic') {
    if (mode === 'generic' && typeof source === 'number') {
      integer(source);
      source = undefined;
    }
    // Keep each box next to its value so advancing and compacting the head
    // cannot separate equal JS primitives from their different CLR types.
    const values = [], input = {};
    if (source != null) {
      const items = typedEnumerables.get(source)?.(input) ?? source;
      for (const item of iterate(items,tick))
        values.push({item:copyValue(item),box:Array.isArray(source) ? boxedAt(source,values.length) : input.type});
    }
    const state = { values, head: 0, mode };
    const enumerate = box => deferred(function* () {
      const current = state.values, end = current.length;
      for (let i = state.head; i < end; i++) {
        tick();
        if (box) box.type = current[i].box;
        yield copyValue(current[i].item);
      }
    });
    const sequence = enumerate();
    typedEnumerables.set(sequence,enumerate);
    queues.set(sequence, state);
    return sequence;
  }

  function member(value, key, options = {}) {
    const state = queues.get(value);
    if (!state) return;
    const {mode} = state;
    const empty = () => state.head === state.values.length;
    const type = typeArguments(isType?.hostTypes?.get(value)?.[0] ?? options.receiverType ?? '')[0];
    const boxed = ['object','dynamic','ValueType'].includes(simple(type));
    if (key === 'Count' && !options.call) return read(state.values.length - state.head);
    function push(item,box) {
      state.values.push({item:copyValue(item,type),box});
    }
    const enqueue = boxed ? withCallContext(item=>push(item),(_,[hint],item)=>push(item,hint?.boxedType ?? hint?.type))
      : item=>push(item);
    function take(remove,result) {
      if (empty()) throw new Thrown({Name:'InvalidOperationException', Message:'Queue is empty'});
      const current = state.values[state.head];
      if (result) {
        result.type = type;
        if (boxed) result.boxedType = current.box;
      }
      const item = copyValue(current.item, type);
      if (remove && ++state.head * 2 >= state.values.length) {
        state.values = state.values.slice(state.head);
        state.head = 0;
      }
      return item;
    }
    function tryTake(output, remove) {
      if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
      const available = !empty();
      const box = available && boxed ? state.values[state.head].box : undefined;
      inferOutType(output,type);
      output.set(available ? take(remove) : defaultValue(type),type,box);
      if (boxed) output.boxedType = box;
      return available;
    }
    if (mode === 'blocking') return method({
      Add: enqueue,
      TryTake: output => tryTake(output, true)
    }, key);
    if (mode === 'generic' && (key === 'Dequeue' || key === 'Peek'))
      return read(withCallContext(()=>take(key === 'Dequeue'),result=>take(key === 'Dequeue',result)));
    return method({
      Enqueue: enqueue,
      TryDequeue: output => tryTake(output, true),
      TryPeek: output => tryTake(output, false),
      ToArray() {
        const result = Array.from(iterate(value,tick));
        if (boxed) for (let i=0;i<result.length;i++) markBox(result,i,state.values[state.head+i].box);
        if (type) Object.defineProperty(result,Symbol.for('csharp.arrayType'),{value:type+'[]'});
        return result;
      },
      Clear() { state.head = 0; state.values = []; }
    }, key);
  }
  return {create, member};
}
