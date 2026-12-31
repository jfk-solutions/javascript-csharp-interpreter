import { binary } from './operators.js';
import { deconstruction } from './deconstruction.js';
import { simple, typeArguments } from './types.js';
import { scalarType } from './generics.js';
import { decimalOp, isDecimal } from '../decimal.js';
import { spanAccess } from './spans.js';
import { isTuple } from './tuples.js';
import { markBox } from './boxing.js';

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
  const {fields} = deconstruction(p);
  const {tick,scope,declare,isType,member,format} = p;
  // Keep bindings provisional until the whole pattern succeeds. A failed
  // alternative must leave no names behind for the following alternative.
  const patternCells = new WeakSet();
  function match(pattern,value,locals,sourceType,declaredType = sourceType,cache = {}) {
    // "if (items is not [var x]) return;" assigns x on the false branch.
    // Commit the inner pattern's successful captures before negation.
    if (pattern.kind==='not') return !match(pattern.pattern,value,locals,sourceType,declaredType,cache);
    const staged = scope(locals);
    if (!matches(pattern,value,staged,sourceType,declaredType,cache)) return false;
    for (const [name,cell] of staged.bindings) {
      if (locals.bindings.has(name) && !patternCells.has(locals.bindings.get(name)))
        throw new Error('Duplicate local ' + name);
      patternCells.add(cell);
      locals.bindings.set(name,cell);
    }
    return true;
  }

  // Share each path's reads across alternatives of one match. Distinct
  // paths to the same object may still have different side effects.
  function cached(parent,key,read) {
    const children = parent.children ??= new Map();
    if (!children.has(key)) children.set(key,read());
    return children.get(key);
  }
  function readField(field,element) {
    return {value:field.get(),type:field.boxedType ?? field.type ?? element,declared:field.type ?? element};
  }
  function deconstruct(value,items,sourceType) {
    const declared = fields(value,items.length,items);
    if (declared) return declared;
    const pair = p.deconstruct(value);
    if (pair) return pair.values.length===items.length ?
      pair.values.map((v,i)=>({get:()=>v,type:pair.types[i]})) : undefined;
    if (Array.isArray(value) && value.length !== items.length) return;
    return items.map((sub,i)=>member(value,(!isTuple(value) && sub.label) || 'Item'+(i+1),
      {optional:true,receiverType:sourceType}));
  }

  function sliceOf(value,index,count,type,span) {
    if (span) return {value:span.slice(index,count),type:span.type};
    if (typeof value === 'string') return {value:value.slice(index,index+count),type:'string'};
    if (!Array.isArray(value)) {
      const slice = member(value,'Slice',{call:true,optional:true,receiverType:type});
      if (slice) {
        const hint = {};
        const result = p.call(slice.get(),[index,count],[],hint);
        return {value:result,type:hint.type ?? scalarType(result) ?? type};
      }
    }
    const items = [];
    const element = itemType(type);
    for (let j=0; j<count; j++) {
      tick();
      const field = member(value,index+j,{index:true,receiverType:type});
      items.push(p.copyValue(field.get(),element));
      const boxed = field.boxedType;
      if (boxed) markBox(items,j,boxed);
    }
    if (element) Object.defineProperty(items,Symbol.for('csharp.arrayType'),{value:element+'[]'});
    return {value:items,type};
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
    if (boxed && ['number','bigint','string'].includes(typeof value) &&
        simple(sourceType) !== simple(hint.type ?? scalarType(constant))) return false;
    if (op === '==' && Number.isNaN(value) && Number.isNaN(constant)) return true;
    return binary(op,value,constant,format);
  }

  function matches(pattern,value,locals,sourceType,declaredType = sourceType,cache = {}) {
    tick();
    // Type and constant patterns on a declared union inspect the payload.
    // Boxing first (object or IUnion) tests the wrapper, as do var and {}.
    const type = p.scriptType(value);
    if (type?.kind === 'union' && !['object','IUnion','ValueType'].includes(simple(declaredType)) &&
        (['constant','relational','list','type'].includes(pattern.kind) || pattern.name)) {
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
    const test = node=>matches(node,value,locals,sourceType,declaredType,cache);
    switch (pattern.kind) {
      case 'discard': return true;
      case 'constant': case 'relational': return compare(pattern,value,locals,sourceType,declaredType);
      case 'and':
        // The right side sees the type narrowed by the left pattern.
        return test(pattern.left) && matches(pattern.right,value,locals,sourceType,narrowedType(pattern.left) ?? declaredType,cache);
      case 'or': return match(pattern.left,value,locals,sourceType,declaredType,cache) || test(pattern.right);
      case 'not': return !matches(pattern.pattern,value,scope(locals),sourceType,declaredType,cache);
      case 'list': {
        if (value == null) return false;
        const span = spanAccess(value,sourceType);
        const length = span?.length ?? cached(cache,'#length',()=>
          (member(value,'Length',{optional:true}) ?? member(value,'Count',{optional:true}))?.get());
        if (!Number.isSafeInteger(length) || length < 0) return false;
        const rest = pattern.items.findIndex(n=>n.kind === 'slice');
        const element = itemType(sourceType);
        const extra = length - pattern.items.length;
        if (rest < 0 ? extra !== 0 : extra < -1) return false;
        for (const [i,sub] of pattern.items.entries()) {
          if (sub.kind==='discard') continue;
          if (sub.kind === 'slice') {
            if (i !== rest) throw new Error('More than one slice pattern');
            if (sub.pattern?.kind==='discard') continue;
            if (sub.pattern || sub.binding && sub.binding !== '_') {
              const slice = cached(cache,'#slice'+i+':'+extra,()=>sliceOf(value,i,extra+1,sourceType,span));
              if (sub.pattern && !matches(sub.pattern,slice.value,locals,slice.type,slice.type,slice)) return false;
              if (sub.binding && sub.binding !== '_') declare(locals,sub.binding,slice.value,slice.type);
            }
          } else {
            const pos = rest >= 0 && i > rest ? i+extra : i;
            const field = cached(cache,pos,()=>readField(span ? span.at(pos) :
              member(value,pos,{index:true,receiverType:sourceType}),element));
            if (!matches(sub,field.value,locals,field.type,field.declared,field)) return false;
          }
        }
        break;
      }
      case 'positional': {
        if (value == null || pattern.name && !isType(value,pattern.name,sourceType)) return false;
        const fields = cached(cache,'#tuple'+pattern.items.length,()=>deconstruct(value,pattern.items,sourceType));
        if (!fields) return false;
        for (const [i,sub] of pattern.items.entries()) {
          if (sub.kind==='discard') continue;
          if (!fields[i]) return false;
          const field = cached(fields,i,()=>readField(fields[i]));
          if (!matches(sub,field.value,locals,field.type,field.declared,field)) return false;
        }
        break;
      }
      case 'property': case 'type':
        if (value == null || pattern.name && !isType(value,pattern.name,sourceType)) return false;
        for (const {key,pattern:sub} of pattern.properties ?? []) {
          let current = value, currentType = pattern.name ?? sourceType, entry = cache;
          const parts = key.split('.');
          for (const [i,part] of parts.entries()) {
            if (current == null) return false;
            if (i===parts.length-1 && sub.kind==='discard') break;
            entry = cached(entry,part,()=>readField(spanAccess(current,currentType)?.member(part) ??
              member(current,part,{receiverType:currentType})));
            current = entry.value;
            currentType = entry.type;
          }
          if (sub.kind!=='discard' && !matches(sub,current,locals,currentType,entry.declared,entry)) return false;
        }
        break;
      case 'var': break;
      default: throw new Error('Unsupported pattern ' + pattern.kind);
    }
    if (pattern.binding && pattern.binding !== '_') {
      // A var pattern on an object element still introduces an object
      // variable. Keep its dynamic type separately for is and GetType().
      const target = pattern.name ?? declaredType ?? sourceType;
      if (['object','dynamic'].includes(simple(target))) {
        const cell = declare(locals,pattern.binding,value,target,false,undefined,declaredType);
        cell.boxedType = sourceType;
      } else declare(locals,pattern.binding,value,target);
    }
    return true;
  }

  return match;
}
