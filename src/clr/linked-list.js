import { Thrown } from '../runtime/errors.js';
import { canonical } from '../runtime/generics.js';
import { genericMethod, withArgumentTypes } from '../runtime/host.js';
import { deferred, iterate, method, read } from './sequence.js';

const modules = new WeakMap();
const fail = (Name, Message) => { throw new Thrown({ Name, Message }); };
const invalid = message => fail('InvalidOperationException', message);
const missing = () => fail('ArgumentNullException', 'Expected a linked list node');

export function linkedLists(runtime, copyTo, contains) {
  // LINQ and the optional generic namespace must resolve the same nodes.
  if (modules.has(runtime)) return modules.get(runtime);
  const { tick, tag, copyValue = value => value, valueEquals = Object.is } = runtime;
  const lists = new WeakMap(), nodes = new WeakMap();
  const name = element => 'LinkedList<' + element + '>';
  const nodeName = element => 'LinkedListNode<' + element + '>';

  function makeNode(element, value) {
    const self = Object.freeze(Object.create(null));
    const node = {self, element, value:copyValue(value), owner:null, prev:null, next:null};
    nodes.set(self, node);
    tag?.(self, nodeName(element), 'System.Collections.Generic.' + nodeName(element), 'LinkedListNode');
    return node;
  }

  function attach(list, prev, next, node) {
    if (node.owner) invalid('The node already belongs to a list');
    node.owner = list;
    node.prev = prev;
    node.next = next;
    if (prev) prev.next = node;
    else list.first = node;
    if (next) next.prev = node;
    else list.last = node;
    list.count++;
    list.version++;
  }

  function detach(list, node) {
    if (node.prev) node.prev.next = node.next;
    else list.first = node.next;
    if (node.next) node.next.prev = node.prev;
    else list.last = node.prev;
    node.prev = node.next = node.owner = null;
    list.count--;
    list.version++;
  }

  function* enumerate(list, version) {
    let node = list.first;
    while (true) {
      tick();
      if (version !== list.version) invalid('The list changed during enumeration');
      if (!node) return;
      yield copyValue(node.value, list.element);
      node = node.next;
    }
  }

  const LinkedList = genericMethod(([type], ...args) => {
    if (!type || args.length > 1) throw new TypeError('Expected a type and optional collection');
    const element = canonical(type);
    const list = {element, first:null, last:null, count:0, version:0};
    list.self = deferred(() => enumerate(list, list.version));
    if (args.length) {
      if (args[0] == null) fail('ArgumentNullException', 'Missing collection');
      for (const value of iterate(args[0], tick)) attach(list, list.last, null, makeNode(element, value));
    }
    lists.set(list.self, list);
    tag?.(list.self, name(element), 'System.Collections.Generic.' + name(element), 'LinkedList',
      'ICollection<' + element + '>', 'IEnumerable<' + element + '>', 'IReadOnlyCollection<' + element + '>');
    return list.self;
  });
  const LinkedListNode = genericMethod(([type], ...args) => {
    if (!type || args.length !== 1) throw new TypeError('Expected a type and a node value');
    return makeNode(canonical(type), args[0]).self;
  });

  function nodeMember(node, key) {
    const type = nodeName(node.element);
    if (key === 'Next') return {type, property:true, get:() => node.next?.self ?? null};
    if (key === 'Previous') return {type, property:true, get:() => node.prev?.self ?? null};
    if (key === 'List') return {type:name(node.element), property:true, get:() => node.owner?.self ?? null};
    if (key === 'Value') return {
      type:node.element, property:true,
      get:() => copyValue(node.value, node.element),
      set:item => { node.value = copyValue(item); }
    };
  }

  function member(value, key, context) {
    if (nodes.has(value)) return nodeMember(nodes.get(value), key);
    const list = lists.get(value);
    if (!list) return;
    const type = nodeName(list.element);
    if (!context.call) {
      if (key === 'Count') return read(list.count);
      if (key === 'First') return {type, property:true, get:() => list.first?.self ?? null};
      if (key === 'Last') return {type, property:true, get:() => list.last?.self ?? null};
    }
    function owned(handle) {
      if (handle == null) missing();
      const node = nodes.get(handle);
      if (node?.owner !== list) invalid('The node does not belong to this list');
      return node;
    }
    function find(item, reverse = false) {
      let node = reverse ? list.last : list.first;
      while (node) {
        tick();
        if (valueEquals(node.value, item)) return node;
        node = reverse ? node.prev : node.next;
      }
    }
    // The node overloads reattach an existing handle, whereas value
    // overloads create a fresh handle or search by element equality.
    function mutate(hints, ...args) {
      const relative = key === 'AddBefore' || key === 'AddAfter';
      if (args.length !== (relative ? 2 : 1)) throw new TypeError('Invalid linked list arguments');
      const anchor = relative ? owned(args[0]) : null;
      const item = args.at(-1), node = nodes.get(item);
      if (item == null && (hints.at(-1)?.endsWith(type) || runtime.defaultValue?.(list.element) != null)) missing();
      const byNode = node?.element === list.element;
      if (key === 'Remove') {
        const found = byNode ? owned(item) : find(item);
        if (found) detach(list, found);
        if (!byNode) return !!found;
        return;
      }
      const added = byNode ? node : makeNode(list.element, item);
      if (key === 'AddFirst') attach(list, null, list.first, added);
      if (key === 'AddLast') attach(list, list.last, null, added);
      if (key === 'AddBefore') attach(list, anchor.prev, anchor, added);
      if (key === 'AddAfter') attach(list, anchor, anchor.next, added);
      if (!byNode) return added.self;
    }
    if (['AddFirst','AddLast','AddBefore','AddAfter','Remove'].includes(key))
      return read(withArgumentTypes((...args) => mutate([], ...args), mutate));
    function remove(node) {
      if (!node) invalid('The linked list is empty');
      detach(list, node);
    }
    return method({
      Clear() {
        list.version++;
        while (list.first) { tick(); detach(list, list.first); }
      },
      Contains: contains(value, item => !!find(item)),
      CopyTo: (target, index) => copyTo(value, target, index, list.count, list.element),
      Find: item => find(item)?.self ?? null,
      FindLast: item => find(item, true)?.self ?? null,
      RemoveFirst: () => remove(list.first),
      RemoveLast: () => remove(list.last)
    }, key);
  }

  const result = {classes:{LinkedList, LinkedListNode}, member};
  modules.set(runtime, result);
  return result;
}
