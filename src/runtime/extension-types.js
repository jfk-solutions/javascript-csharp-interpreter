import {canonical,projection} from './generics.js';
import {typePath} from './types.js';

const normalize = name=>canonical(name.replace(/^global::/,''));
const openName = parts=>parts.map(({name,args})=>args.length
  ? name+'<'+','.repeat(args.length-1)+'>' : name).join('.');

// Compare open declarations, then bind their arguments separately. A short
// name may refer to a qualified type, but A.Box and B.Box are distinct.
function sameDeclaration(left,right,lookupType,owner) {
  const a = openName(left), b = openName(right);
  if (a === b) return true;
  const x = lookupType?.(a,owner), y = lookupType?.(b,owner);
  if (x || y) return x === y;
  return (a.endsWith('.'+b) && !b.includes('.')) || (b.endsWith('.'+a) && !a.includes('.'));
}

export function extensionBlockTypes(method,receiverType,lookupType,owner) {
  if (!method.extensionType) return [];
  if (!receiverType || receiverType === 'var' || receiverType === 'dynamic')
    return method.extensionStatic ? false : undefined;
  const parameters = method.extensionGeneric ?? [];
  const pattern = normalize(method.extensionType);
  const actual = normalize(receiverType);
  function match(name) {
    const bindings = new Map();
    function bind(left,right,depth) {
      if (depth > 64) throw new RangeError('Extension receiver depth limit');
      if (parameters.includes(left)) {
        if (bindings.has(left)) return bindings.get(left) === right;
        bindings.set(left,right);
        return true;
      }
      const suffix = /(?:\[,*\]|\?)$/.exec(left)?.[0];
      if (suffix) return right.endsWith(suffix) &&
        bind(left.slice(0,-suffix.length),right.slice(0,-suffix.length),depth+1);
      const expected = typePath(left), supplied = typePath(right);
      const args = expected.flatMap(p=>p.args);
      if (!method.extensionStatic && depth === 0) {
        if (left === 'object') return true;
        const projected = (expected.length === 1 || left.startsWith('System.Collections.Generic.')) &&
          projection(expected.at(-1).name,right);
        if (projected && projected.length === args.length)
          return args.every((p,i)=>bind(p,projected[i],depth+1));
      }
      if (right.endsWith(']') || right.endsWith('?') || !sameDeclaration(expected,supplied,lookupType,owner))
        return false;
      const values = supplied.flatMap(p=>p.args);
      return args.length === values.length && args.every((p,i)=>bind(p,values[i],depth+1));
    }
    if (!bind(pattern,name,0) || bindings.size !== parameters.length) return false;
    return parameters.map(p=>bindings.get(p));
  }
  const direct = match(actual);
  if (direct || method.extensionStatic) return direct;

  // Instance extensions can also bind via a closed base or interface.
  // Only inspect metadata, never construct or initialize the receiver.
  const root = lookupType?.(actual,owner);
  if (!root) return false;
  const queue = [root], visited = new Set(queue);
  let result = false;
  for (const type of queue) for (const base of type.bases ?? []) {
    const parent = lookupType(base,type);
    const args = match(normalize(parent?.closedName ?? base));
    if (args) {
      if (result && args.some((arg,i)=>arg !== result[i])) return false;
      result = args;
    } else if (parent && !visited.has(parent)) {
      if (visited.size >= 256) throw new RangeError('Extension inheritance limit');
      visited.add(parent);
      queue.push(parent);
    }
  }
  return result;
}

export function extensionTypes(method,receiverType,explicitTypes,lookupType,owner) {
  if (!method.extensionType) return explicitTypes?.length ? explicitTypes : undefined;
  const arity = (method.generic?.length ?? 0) - (method.extensionGeneric?.length ?? 0);
  if (explicitTypes?.length && explicitTypes.length !== arity) return false;
  const block = extensionBlockTypes(method,receiverType,lookupType,owner);
  if (block === false || block === undefined) return block;
  if (arity && !explicitTypes?.length) return;
  return [...block,...(explicitTypes ?? [])];
}
