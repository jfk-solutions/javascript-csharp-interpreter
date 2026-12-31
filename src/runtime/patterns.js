import { binary } from './operators.js';
import { referenceArgument } from './references.js';
import { simple, typeArguments } from './types.js';
import { scalarType } from './generics.js';
import { decimalOp, isDecimal } from '../decimal.js';

const sequences = new Set([
  'List','IList','IReadOnlyList','Span','ReadOnlySpan','IEnumerable','ICollection',
  'IReadOnlyCollection','Queue','Stack','HashSet','LinkedList','SortedSet','ISet',
  'ConcurrentQueue','ConcurrentStack','BlockingCollection'
]);

// Each successive and-pattern inherits the most recent explicit type test.
const narrowings = new WeakMap();
function narrowedType(pattern) {
  if (pattern.kind !== 'and') return pattern.name;
  if (!narrowings.has(pattern))
    narrowings.set(pattern,narrowedType(pattern.right) ?? narrowedType(pattern.left));
  return narrowings.get(pattern);
}

export function itemType(type) {
  if (typeof type !== 'string') return;
  if (simple(type) === 'string') return 'char';
  const array = /^(.*)\[,*\]\??$/.exec(type);
  if (array) return array[1];
  if (sequences.has(simple(type))) return typeArguments(type)[0];
}

export function patterns(p,evaluate) {
  const {tick,scope,declare,isType,member,format} = p;
  // Keep bindings provisional until the whole pattern succeeds. A failed
  // alternative must leave no names behind for the following alternative.
  const patternCells = new WeakSet();
  function match(pattern,value,locals,sourceType,declaredType = sourceType) {
    const staged = scope(locals);
    if (!matches(pattern,value,staged,sourceType,declaredType)) return false;
    for (const [name,cell] of staged.bindings) {
      if (locals.bindings.has(name) && !patternCells.has(locals.bindings.get(name)))
        throw new Error('Duplicate local ' + name);
      patternCells.add(cell);
      locals.bindings.set(name,cell);
    }
    return true;
  }

  function deconstruct(value,items) {
    const type = p.scriptType(value);
    const method = type?.methods.find(m=>m.name === 'Deconstruct' && !m.static &&
      m.parameters.length === items.length && m.parameters.every(arg=>arg.modifier === 'out'));
    const names = method?.params ?? (type?.kind === 'record' ? type.methods.find(m=>m.primary)?.params : null);
    if (names && names.length !== items.length) return;
    for (const [i,sub] of items.entries()) {
      if (sub.label && names && sub.label !== names[i]) throw new Error('Invalid positional label ' + sub.label);
    }
    if (method) {
      const slots = method.parameters.map(({type,modifier})=> {
        let current;
        return referenceArgument(type,modifier,()=>current,v=>{current=v;},p.signal);
      });
      p.call(member(value,'Deconstruct',{call:true}).get(),slots,[]);
      return slots;
    }
    if (Array.isArray(value) && value.length !== items.length) return;
    return items.map((sub,i)=>member(value,names?.[i] ?? sub.label ?? 'Item'+(i+1),{optional:true}));
  }

  function sliceOf(value,index,count) {
    if (typeof value === 'string') return value.slice(index,index+count);
    if (!Array.isArray(value)) {
      const slice = member(value,'Slice',{call:true,optional:true});
      if (slice) return slice.get()(index,count);
    }
    const items = [];
    for (let j=0; j<count; j++) {
      tick();
      items.push(member(value,index+j,{index:true}).get());
    }
    return items;
  }
  function compare(pattern,value,locals,sourceType,declaredType) {
    const op = pattern.kind === 'constant' ? '==' : pattern.op;
    if (value == null && op !== '==') return false;
    const hint = {};
    const constant = evaluate(pattern.expr,locals,undefined,hint);
    const boxed = ['object','dynamic'].includes(simple(declaredType));
    if (isDecimal(value) || isDecimal(constant)) {
      if (!isDecimal(value)) return false;
      // An integral constant has an implicit conversion to decimal when
      // matching a decimal input. Boxed inputs require the exact runtime type.
      if (!boxed && simple(hint.type) === 'char' && typeof constant === 'string')
        return decimalOp(op,value,constant.charCodeAt(0));
      if (!isDecimal(constant) && (
        boxed ||
        ['double','float'].includes(simple(hint.type)) ||
        !Number.isSafeInteger(constant) && typeof constant !== 'bigint'
      )) return false;
      return decimalOp(op,value,constant);
    }
    if (boxed && (typeof value === 'number' || typeof value === 'bigint') &&
        simple(sourceType) !== simple(hint.type ?? scalarType(constant))) return false;
    if (op === '==' && Number.isNaN(value) && Number.isNaN(constant)) return true;
    return binary(op,value,constant,format);
  }

  function matches(pattern,value,locals,sourceType,declaredType = sourceType) {
    tick();
    // Test a union's payload for case patterns, retaining the wrapper when
    // the pattern explicitly requests the union itself or its Value property.
    const type = p.scriptType(value);
    if (type?.kind === 'union' &&
        (['constant','relational','list'].includes(pattern.kind) ||
        (pattern.name && !isType(value,pattern.name,sourceType)))) {
      const payload = member(value,'Value');
      value = payload.get();
      sourceType = payload.boxedType ?? payload.type;
      declaredType = payload.type;
    }
    // Script types preserve distinctions (e.g. 1L and 1UL) erased by JS
    // numbers. Infer only when the host provided no more specific type.
    if (isDecimal(value)) sourceType = 'decimal';
    else if (!sourceType || ['object','dynamic','var'].includes(simple(sourceType)))
      sourceType = scalarType(value) ?? sourceType;
    const test = node=>matches(node,value,locals,sourceType,declaredType);
    switch (pattern.kind) {
      case 'discard': return true;
      case 'constant': case 'relational': return compare(pattern,value,locals,sourceType,declaredType);
      case 'and':
        // The right side sees the type narrowed by the left pattern.
        return test(pattern.left) && matches(pattern.right,value,locals,sourceType,narrowedType(pattern.left) ?? declaredType);
      case 'or': return match(pattern.left,value,locals,sourceType,declaredType) || test(pattern.right);
      case 'not': return !matches(pattern.pattern,value,scope(locals),sourceType,declaredType);
      case 'list': {
        if (value == null) return false;
        const length = (member(value,'Length',{optional:true}) ?? member(value,'Count',{optional:true}))?.get();
        if (!Number.isSafeInteger(length) || length < 0) return false;
        const rest = pattern.items.findIndex(n=>n.kind === 'slice');
        const element = itemType(sourceType);
        const extra = length - pattern.items.length;
        if (rest < 0 ? extra !== 0 : extra < -1) return false;
        for (const [i,sub] of pattern.items.entries()) {
          if (sub.kind === 'slice') {
            if (i !== rest) throw new Error('More than one slice pattern');
            if (sub.pattern || sub.binding && sub.binding !== '_') {
              const slice = sliceOf(value,i,extra+1);
              if (sub.pattern && !matches(sub.pattern,slice,locals,sourceType)) return false;
              if (sub.binding && sub.binding !== '_') declare(locals,sub.binding,slice,sourceType);
            }
          } else {
            const pos = rest >= 0 && i > rest ? i+extra : i;
            const field = member(value,pos,{index:true});
            if (!matches(sub,field.get(),locals,field.boxedType ?? field.type ?? element,field.type ?? element)) return false;
          }
        }
        break;
      }
      case 'positional': {
        if (value == null || pattern.name && !isType(value,pattern.name,sourceType)) return false;
        const fields = deconstruct(value,pattern.items);
        if (!fields) return false;
        for (const [i,sub] of pattern.items.entries()) {
          const field = fields[i];
          if (!field || !matches(sub,field.get(),locals,field.boxedType ?? field.type,field.type)) return false;
        }
        break;
      }
      case 'property': case 'type':
        if (value == null || pattern.name && !isType(value,pattern.name,sourceType)) return false;
        for (const {key,pattern:sub} of pattern.properties ?? []) {
          let current = value, currentType = sourceType, fieldType = declaredType;
          for (const part of key.split('.')) {
            if (current == null) return false;
            const field = member(current,part,{receiverType:currentType});
            current = field.get();
            currentType = field.boxedType ?? field.type;
            fieldType = field.type;
          }
          if (!matches(sub,current,locals,currentType,fieldType)) return false;
        }
        break;
      case 'var': break;
      default: throw new Error('Unsupported pattern ' + pattern.kind);
    }
    if (pattern.binding && pattern.binding !== '_') declare(locals,pattern.binding,value,pattern.name ?? sourceType);
    return true;
  }

  return match;
}
