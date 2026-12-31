import { deferred, isSequence, iterate, method, read, typedEnumerables } from './sequence.js';
import { equality } from './linq-equality.js';
import { stringComparerKey } from './system/strings.js';
import { genericMethod } from '../runtime/host.js';
import { inferOutType, isReference } from '../runtime/references.js';
import { boxedAt } from '../runtime/boxing.js';
import { isTuple, makeTuple, tupleSlot } from '../runtime/tuples.js';
import { Thrown } from '../runtime/errors.js';

function invalid(message) {
  throw new Thrown({Name:'InvalidOperationException', Message:message});
}

export function priorityQueues(runtime, {compare, checkCapacity, grow, contextual, objectSlot, boxType}) {
  const {tick, copyValue = value => value, defaultValue = () => null} = runtime;
  const queues = new WeakMap(), views = new WeakMap();
  const standard = Object.freeze({Compare:compare});

  const construct = genericMethod(([element,priority], input, comparer) => {
    let capacity = 0, source;
    if (typeof input === 'number') capacity = checkCapacity(input);
    else if (isSequence(input)) source = input;
    else if (input != null) comparer = input;

    let order;
    if (comparer == null || comparer === standard) order = compare;
    else if (stringComparerKey(comparer)) order = comparer.Compare;
    else if (runtime.scriptType?.(comparer) && runtime.isType(comparer,'IComparer'))
      order = runtime.member(comparer,'Compare',{call:true}).get();
    else throw new TypeError('Unsupported priority comparer');

    const handle = Object.freeze(Object.create(null)), heap = [];
    const state = {capacity, heap, comparer:comparer ?? standard, element};
    let version = 0;
    const boxedElement = objectSlot(element), boxedPriority = objectSlot(priority);
    function entry(item, rank, hints) {
      return {
        item:copyValue(item,element), rank:copyValue(rank,priority),
        itemBox:boxedElement ? hints[0]?.boxedType ?? hints[0]?.type : undefined,
        rankBox:boxedPriority ? hints[1]?.boxedType ?? hints[1]?.type : undefined
      };
    }
    function unchanged(expected) {
      if (version !== expected) invalid('Priority queue was modified');
    }
    function less(left,right) {
      tick();
      const expected = version;
      const result = order(copyValue(left.rank,priority),copyValue(right.rank,priority));
      unchanged(expected);
      if (!Number.isInteger(result)) throw new TypeError('Expected integer priority comparison');
      return result < 0;
    }

    // Quaternary min heap. Determine all moves before touching the backing
    // array so a throwing comparer cannot leave a half-updated queue.
    function place(index,node,size) {
      const moves = [];
      let dest = index;
      if (dest && less(node,heap[(dest-1)>>2])) {
        do {
          dest = (dest-1)>>2;
          moves.push(dest);
        } while (dest && less(node,heap[(dest-1)>>2]));
      } else {
        while (4*dest+1 < size) {
          let best = 4*dest+1;
          const end = Math.min(best+4,size);
          for (let i=best+1;i<end;i++) if (less(heap[i],heap[best])) best = i;
          if (!less(heap[best],node)) break;
          moves.push(best);
          dest = best;
        }
      }
      for (const from of moves) {
        heap[index] = heap[from];
        index = from;
      }
      heap[index] = node;
      version++;
    }
    function enqueue(node) {
      const size = checkCapacity(heap.length+1);
      place(size-1,node,size);
      grow(state,size);
    }
    function removeAt(index) {
      const last = heap.length-1;
      if (last !== index) place(index,heap[last],last);
      else version++;
      heap.pop();
    }
    function range(items,rank,hints) {
      if (items == null) throw new Thrown({Name:'ArgumentNullException', Message:'Missing items'});
      const box = {};
      const source = boxedElement && hints ? typedEnumerables.get(items)?.(box) ?? items : items;
      let index = 0;
      for (const item of iterate(source,tick)) {
        if (hints) {
          if (boxedElement && Array.isArray(items)) box.type = boxedAt(items,index++);
          enqueue(entry(item,rank,[box,hints[1]]));
        } else {
          if (!isTuple(item) || item.length !== 2) throw new TypeError('Expected (element, priority) tuple');
          const hint = i => ({boxedType:boxedAt(item,i),type:tupleSlot(item,'Item'+(i+1))?.type});
          enqueue(entry(item[0],item[1],[hint(0),hint(1)]));
        }
      }
    }
    function peek() {
      if (!heap.length) invalid('Priority queue is empty');
      return heap[0];
    }
    function result(context,node) {
      context.type = element;
      context.boxedType = node.itemBox;
      return copyValue(node.item,element);
    }
    function outputs(index,item,rank,remove) {
      for (const output of [item,rank])
        if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
      const node = heap[index];
      if (node && remove) removeAt(index);
      inferOutType(item,element);
      inferOutType(rank,priority);
      item.set(node ? copyValue(node.item,element) : defaultValue(element),element,node?.itemBox);
      rank.set(node ? copyValue(node.rank,priority) : defaultValue(priority),priority,node?.rankBox);
      if (boxedElement) item.boxedType = node?.itemBox;
      if (boxedPriority) rank.boxedType = node?.rankBox;
      return !!node;
    }
    function* enumerate(expected) {
      for (const node of heap) {
        tick();
        unchanged(expected);
        yield makeTuple([copyValue(node.item,element),copyValue(node.rank,priority)],[
          {name:'Element',type:element,boxedType:node.itemBox},
          {name:'Priority',type:priority,boxedType:node.rankBox}
        ],copyValue);
      }
      unchanged(expected);
    }
    state.view = deferred(() => enumerate(version));
    views.set(state.view,heap);
    state.methods = {
      Enqueue:contextual((_,hints,item,rank) => enqueue(entry(item,rank,hints))),
      EnqueueRange:contextual((_,hints,items,...args) => {
        if (args.length) range(items,args[0],hints);
        else range(items);
      }),
      Peek:contextual(context => result(context,peek())),
      Dequeue:contextual(context => {
        const node = peek();
        removeAt(0);
        return result(context,node);
      }),
      EnqueueDequeue:contextual((context,hints,item,rank) => {
        const node = entry(item,rank,hints), first = heap[0];
        if (!first || !less(first,node)) return result(context,node);
        place(0,node,heap.length);
        return result(context,first);
      }),
      DequeueEnqueue:contextual((context,hints,item,rank) => {
        const first = peek();
        place(0,entry(item,rank,hints),heap.length);
        return result(context,first);
      }),
      TryPeek:(item,rank) => outputs(0,item,rank,false),
      TryDequeue:(item,rank) => outputs(0,item,rank,true),
      Remove:contextual((_,hints,item,found,rank,comparer) => {
        const {equals} = equality(comparer,runtime);
        const expected = version;
        const index = heap.findIndex(node => {
          tick();
          if (comparer == null && boxedElement && boxType(node.itemBox) !== boxType(hints[0]?.boxedType ?? hints[0]?.type))
            return false;
          const match = equals(copyValue(node.item,element),item,{type:element,boxedType:node.itemBox},hints[0]);
          unchanged(expected);
          return match;
        });
        return outputs(index,found,rank,true);
      }),
      EnsureCapacity:size => grow(state,checkCapacity(size)),
      TrimExcess() {
        if (heap.length < Math.floor(state.capacity*0.9)) state.capacity = heap.length;
      },
      Clear() { heap.length = 0; version++; }
    };
    if (source) {
      range(source);
      state.capacity = heap.length;
    }
    queues.set(handle,state);
    return handle;
  });

  function member(value,key,context) {
    const state = queues.get(value);
    if (!state) {
      if (key === 'Count' && !context.call && views.has(value)) return read(views.get(value).length);
      return;
    }
    if (key === 'Count') return read(state.heap.length);
    if (key === 'Capacity') return read(state.capacity);
    if (key === 'Comparer') return read(state.comparer);
    if (key === 'UnorderedItems') return read(state.view);
    const ref = method(state.methods,key);
    if (ref && ['Peek','Dequeue','EnqueueDequeue','DequeueEnqueue'].includes(key)) ref.result = state.element;
    return ref;
  }
  return {construct,member};
}
