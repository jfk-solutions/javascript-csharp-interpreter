import {math, mathResult} from './system/math.js';
import {simple} from '../runtime/types.js';

const strings = new Map();
for (const [type,methods] of Object.entries({
  string:'Trim TrimStart TrimEnd ToUpper ToLower ToUpperInvariant ToLowerInvariant Substring Replace ReplaceLineEndings Insert Remove PadLeft PadRight Normalize',
  bool:'Contains StartsWith EndsWith Equals IsNormalized',
  int:'IndexOf LastIndexOf IndexOfAny LastIndexOfAny CompareTo GetHashCode',
  'string[]':'Split', 'char[]':'ToCharArray'
})) for (const name of methods.split(' ')) strings.set(name,type);

export function stringResult(name) { return strings.get(name); }

// Infer from declarations only. Never fetch the value of a dotted path.
export function lambdaClr({callee,args},read,receiverType) {
  if (callee.kind !== 'member') return;
  const {name,target} = callee;
  if (receiverType) return simple(receiverType) === 'string' ? stringResult(name) : undefined;
  if (target.kind !== 'name' && !(target.kind === 'member' &&
      target.target.kind === 'name' && target.target.name === 'System')) return;
  if (!['Math','MathF'].includes(target.name) || !Object.hasOwn(math,name) ||
      typeof math[name] !== 'function') return;
  if (target.name === 'MathF') return name === 'Sign' ? 'int' : 'float';
  const result = mathResult(name);
  if (typeof result === 'string') return result;
  const hints = args.map(arg=>({type:read(arg)}));
  if (hints.every(h=>h.type)) return result(hints);
}
