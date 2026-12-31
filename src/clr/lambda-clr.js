import {math, mathResult} from './system/math.js';
import {simple,typeArguments} from '../runtime/types.js';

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
  if (receiverType) {
    const type = simple(receiverType);
    if (type === 'string' && stringResult(name)) return stringResult(name);
    const item = type === 'IGrouping' ? typeArguments(receiverType)[1]
      : type === 'string' ? 'char' : receiverType.endsWith('[]') ? receiverType.slice(0,-2)
      : ['IEnumerable','List','IList','IReadOnlyList','HashSet','Queue','Stack'].includes(type)
        ? typeArguments(receiverType)[0] : undefined;
    if (!item) return;
    switch (name) {
      case 'First': case 'Last': case 'Single': case 'FirstOrDefault': case 'LastOrDefault':
      case 'SingleOrDefault': case 'ElementAt': case 'ElementAtOrDefault': return item;
      case 'Count': return 'int';
      case 'LongCount': return 'long';
      case 'Any': case 'All': case 'Contains': return 'bool';
      case 'ToArray': return item+'[]';
      case 'ToList': return 'List<'+item+'>';
      case 'DefaultIfEmpty': case 'Where': case 'Distinct': case 'Take': case 'Skip':
        return 'IEnumerable<'+item+'>';
    }
    return;
  }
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
