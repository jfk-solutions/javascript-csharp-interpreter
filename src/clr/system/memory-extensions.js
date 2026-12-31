import {arraySpan,spanAccess} from '../../runtime/spans.js';
import {withCallContext} from '../../runtime/host.js';
import {Thrown,makeException} from '../../runtime/errors.js';
import {defaultValue,simple} from '../../runtime/types.js';
import {isDecimal,decimalOp} from '../../decimal.js';
import {isArray,listStates} from '../sequence.js';
import {MemoryExtensions as text,stringComparerKey,stringMember} from './strings.js';

const arrayType = Symbol.for('csharp.arrayType');
const dimensions = Symbol.for('csharp.dimensions');
const spanType = /^(?:System\.)?(?:ReadOnly)?Span<(.+)>$/;
const names = new Set(['AsSpan','Min','Max','Contains','ContainsAny','IndexOf','LastIndexOf',
  'SequenceEqual','StartsWith','EndsWith','Count']);

function data(value,index) {
  const descriptor = Object.getOwnPropertyDescriptor(value,index);
  if (!descriptor || !Object.hasOwn(descriptor,'value')) throw new TypeError('Expected array data');
  return descriptor.value;
}

function source(value,type,expected) {
  const view = spanAccess(value,type);
  const declared = view?.type ?? type;
  let element = spanType.exec(declared)?.[1] ?? declared?.match(/^(.+)\[\]\??$/)?.[1];
  let length,get;
  if (view) {
    length = view.length;
    get = index=>view.at(index).get();
  } else if (typeof value === 'string') {
    element = 'char';
    length = value.length;
    get = index=>value[index];
  } else if (value == null) {
    length = 0;
  } else if (isArray(value) && !listStates.has(value)) {
    const actual = Object.getOwnPropertyDescriptor(value,arrayType)?.value;
    if (Object.getOwnPropertyDescriptor(value,dimensions)?.value?.length > 1)
      throw new TypeError('Expected a one-dimensional array');
    if (typeof actual === 'string' && actual.endsWith('[]')) element = actual.slice(0,-2);
    length = value.length;
    get = index=>data(value,index);
  } else throw new TypeError('Expected an array or managed span');
  if (expected && element && simple(expected)!==simple(element))
    throw new TypeError('Incompatible span element type');
  return {element:expected ?? element,length,get};
}

function compare(a,b) {
  if (a === b) return 0;
  if (isDecimal(a) || isDecimal(b))
    return decimalOp('==',a,b) ? 0 : decimalOp('<',a,b) ? -1 : 1;
  for (const x of [a,b]) if (!['number','bigint','boolean','string'].includes(typeof x))
    throw new TypeError('Expected comparable scalars');
  if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : -1;
  if (Number.isNaN(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function memoryExtensions(runtime) {
  const {tick,valueEquals,copyValue} = runtime;
  function comparison(comparer,ordered) {
    const method = ordered ? 'Compare' : 'Equals';
    if (comparer == null) return ordered ? compare : (a,b)=>a===b ||
      Number.isNaN(a) && Number.isNaN(b) || valueEquals(a,b);
    if (stringComparerKey(comparer)) return comparer[method];
    if (runtime.scriptType?.(comparer) && runtime.isType(comparer,ordered ? 'IComparer' : 'IEqualityComparer'))
      return runtime.member(comparer,method,{call:true}).get();
    throw new TypeError('Unsupported span comparer');
  }

  function extreme(input,maximum,comparer) {
    const order = comparison(comparer,true);
    let best;
    for (let i=0;i<input.length;i++) {
      tick();
      const item = input.get(i);
      if (item == null) continue;
      if (best === undefined || (maximum ? order(item,best)>0 : order(item,best)<0)) best = item;
    }
    if (best !== undefined) return copyValue(best,input.element);
    if (input.element && defaultValue(input.element) == null) return null;
    throw new Thrown(makeException('InvalidOperationException','Sequence contains no elements'));
  }

  function search(name,input,args,hints) {
    const [item,option] = args;
    const multi = isArray(item) || !!spanAccess(item) ||
      typeof item === 'string' && simple(input.element)==='char' && simple(hints[0]?.type)!=='char';
    const pattern = multi ? source(item,hints[0]?.type,input.element) :
      {length:1,get:()=>item};
    const any = name === 'ContainsAny';
    const candidates = any && !multi ? {length:args.length,get:i=>args[i]} : pattern;
    const equal = comparison(any && !multi ? undefined : option,false);
    function match(offset) {
      for (let j=0;j<candidates.length;j++) {
        tick();
        const same = equal(input.get(offset+(any ? 0 : j)),candidates.get(j));
        if (any ? same : !same) return any;
      }
      return !any;
    }
    const last = input.length - (any ? 1 : candidates.length);
    if (name==='SequenceEqual') return last===0 && match(0);
    if (name==='StartsWith') return last>=0 && match(0);
    if (name==='EndsWith') return last>=0 && match(last);
    if (name==='Count' && !pattern.length) return 0;
    const reverse = name==='LastIndexOf';
    let count = 0;
    for (let i=0;i<=last;i++) {
      tick();
      const offset = reverse ? last-i : i;
      if (!match(offset)) continue;
      if (name==='Count') {
        count++;
        i+=pattern.length-1;
      } else return name==='Contains' || any ? true : offset;
    }
    return name==='Count' ? count : name==='Contains' || any ? false : -1;
  }

  function invoke(name,context,hints,value,...args) {
    const declared = hints[0]?.type;
    const expected = context.types?.[0];
    if (name==='AsSpan' && (typeof value === 'string' || value == null && !expected && !declared?.endsWith('[]'))) {
      context.type = 'ReadOnlySpan<char>';
      return text.AsSpan(value,...args);
    }
    const input = source(value,declared,expected);
    if (name==='AsSpan') {
      if (spanAccess(value)) throw new TypeError('Expected an array');
      context.type = 'Span<'+input.element+'>';
      const span = arraySpan(runtime,value ?? [],input.element,context.type);
      return args.length ? spanAccess(span).slice(...args) : span;
    }
    if (name==='Min' || name==='Max') {
      context.type = input.element;
      return extreme(input,name==='Max',args[0]);
    }
    context.type = ['IndexOf','LastIndexOf','Count'].includes(name) ? 'int' : 'bool';
    if (typeof value === 'string' && typeof args[0] === 'string' && typeof args[1] === 'number' &&
        ['Contains','StartsWith','EndsWith'].includes(name)) return stringMember(value,name,tick)(...args);
    return search(name,input,args,hints.slice(1));
  }

  const methods = Object.create(null);
  for (const name of names) methods[name] = withCallContext(
    (...args)=>invoke(name,{},[],...args),
    (context,hints,...args)=>invoke(name,context,hints,...args)
  );
  function member(value,key,context) {
    if (!names.has(key) || value === methods) return;
    const declared = context?.receiverType;
    if (key==='AsSpan' ? !isArray(value) : !spanAccess(value) && !spanType.test(declared)) return;
    const receiver = {type:declared};
    const fn = withCallContext((...args)=>invoke(key,{},[receiver],value,...args),
      (result,hints,...args)=>invoke(key,result,[receiver,...hints],value,...args));
    return {get:()=>fn};
  }
  function convert(value,type) {
    if (!type?.endsWith('>') || !isArray(value)) return;
    const element = spanType.exec(type)?.[1];
    if (!element) return;
    source(value,undefined,element);
    return arraySpan(runtime,value,element,type);
  }
  return {methods:Object.freeze(methods),member,convert};
}
