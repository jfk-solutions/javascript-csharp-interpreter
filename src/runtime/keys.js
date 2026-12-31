import { compositeKinds } from './composites.js';
import { decimalKey, isDecimal } from '../decimal.js';
import { isIndex, isRange } from './range.js';

const tuple = Symbol('tuple'), anonymous = Symbol('anonymous'), end = Symbol('end');
const decimal = Symbol('decimal');
const struct = Symbol('struct');
const index = Symbol('Index'), range = Symbol('Range');

// Only interpreter-created composite values participate. Ordinary reference
// objects remain Map keys by identity, without reading their fields or invoking
// host conversion hooks. Tuple labels are aliases, anonymous field names matter.
function parts(value, path, tick, structKey, depth = 0) {
  if (isIndex(value)) {
    path.push(index,value.IsFromEnd,value.Value);
    return;
  }
  if (isRange(value)) {
    path.push(range,value.Start.IsFromEnd,value.Start.Value,value.End.IsFromEnd,value.End.Value);
    return;
  }
  if (isDecimal(value)) {
    // Keep a decimal distinct from the same digits in an ordinary string.
    path.push(decimal, decimalKey(value));
    return;
  }
  const kind = compositeKinds.get(value);
  const fields = structKey?.(value);
  if (fields) {
    if (depth >= 64) throw new RangeError('Composite key nesting limit exceeded');
    path.push(struct, fields[0]);
    for (let i = 1; i < fields.length; i++) {
      tick();
      parts(fields[i], path, tick, structKey, depth + 1);
    }
    path.push(end);
    return;
  }
  if (!kind) {
    path.push(value);
    return;
  }
  if (depth >= 64) throw new RangeError('Composite key nesting limit exceeded');
  path.push(kind === 'tuple' ? tuple : anonymous);
  for (const key of Object.keys(value)) {
    tick();
    const field = Object.getOwnPropertyDescriptor(value,key);
    if (!Object.hasOwn(field,'value')) throw new TypeError('Expected data field in composite key');
    if (kind === 'anonymous') path.push(key);
    parts(field.value,path,tick,structKey,depth+1);
  }
  path.push(end);
}

// An index per collection or enumeration retains its first representative.
// Intern the component sequence directly to avoid stringification collisions.
export function makeKeySelector(tick, structKey) {
  const root = new Map();
  function select(value, insert = true) {
    if (value == null || typeof value !== 'object') return value;
    const path = [];
    parts(value,path,tick,structKey);
    if (path.length === 1) return value;
    let node = root;
    for (const part of path) {
      if (!node.has(part)) {
        if (!insert) return value;
        node.set(part,new Map());
      }
      node = node.get(part);
    }
    if (insert && !node.has(end)) node.set(end,value);
    return node.get(end) ?? value;
  }
  select.delete = value => {
    if (value == null || typeof value !== 'object') return;
    const path = [], nodes = [root];
    parts(value,path,tick,structKey);
    if (path.length === 1) return;
    for (const part of path) {
      const child = nodes.at(-1).get(part);
      if (!child) return;
      nodes.push(child);
    }
    nodes.at(-1).delete(end);
    for (let i=path.length-1;i>=0 && !nodes[i+1].size;i--)
      nodes[i].delete(path[i]);
  };
  select.clear = () => root.clear();
  return select;
}
