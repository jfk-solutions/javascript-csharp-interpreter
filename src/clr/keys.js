import { compositeKinds } from '../runtime/composites.js';
import { decimalKey, isDecimal } from '../decimal.js';

const tuple = Symbol('tuple'), anonymous = Symbol('anonymous'), end = Symbol('end');
const decimal = Symbol('decimal');

// Only interpreter-created composite values participate. Ordinary reference
// objects remain Map keys by identity, without reading their fields or invoking
// host conversion hooks. Tuple labels are aliases, anonymous field names matter.
function parts(value, path, tick, depth = 0) {
  if (isDecimal(value)) {
    // Keep a decimal distinct from the same digits in an ordinary string.
    path.push(decimal, decimalKey(value));
    return;
  }
  const kind = compositeKinds.get(value);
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
    parts(field.value,path,tick,depth+1);
  }
  path.push(end);
}

// An index per collection or enumeration retains its first representative.
// Intern the component sequence directly to avoid stringification collisions.
export function makeKeySelector(tick) {
  const root = new Map();
  function select(value, insert = true) {
    if (!compositeKinds.has(value) && !isDecimal(value)) return value;
    const path = [];
    parts(value,path,tick);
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
    if (!compositeKinds.has(value) && !isDecimal(value)) return;
    const path = [], nodes = [root];
    parts(value,path,tick);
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
