import {deferred} from '../clr/sequence.js';
import {simple,convert,primitiveMatch,defaultValue} from './types.js';
import {Thrown} from './errors.js';

const elements = new Set(['bool','char','sbyte','byte','short','ushort','int','uint',
  'long','ulong','nint','nuint','float','double','decimal']);
const arrayType = Symbol.for('csharp.arrayType');
const views = new WeakMap();

// The destination must be explicitly managed. In particular, "var" can
// infer a pointer in C#, so reject it before running a size expression.
export function stackElement(node,type) {
  const element = /^(?:System\.)?(?:ReadOnly)?Span<((?:System\.)?\w+)>$/.exec(type)?.[1];
  if (!element || !elements.has(simple(element)))
    throw new Error('Unsafe memory access is unavailable. Expected a managed span of primitive values.');
  const declared = node.name.slice(0,-2);
  if (declared && (!/^(?:System\.)?\w+$/.test(declared) || simple(declared)!==simple(element)))
    throw new TypeError('Incompatible stackalloc element type');
  if (node.init?.length > 100000) throw new RangeError('Invalid array size');
  return element;
}

// A slice retains its backing store. Neither a pointer nor a writable
// JavaScript array is exposed through the span's public members.
export function managedSpan(p,items,element,type,initialized,arrayBacked = false) {
  const initial = p.defaultValue(element);
  // An array view can reference host storage. Never follow inherited slots
  // or invoke host accessors, including after a view has been constructed.
  function read(index) {
    if (!arrayBacked) return items[index];
    const slot = Object.getOwnPropertyDescriptor(items,index);
    if (!slot || !Object.hasOwn(slot,'value')) throw new TypeError('Expected array data');
    return slot.value;
  }
  function write(index,value) {
    if (arrayBacked && !Object.getOwnPropertyDescriptor(items,index)?.writable)
      throw new TypeError('Expected writable array data');
    items[index] = value;
  }
  function store(value) {
    const converted = p.convert(value,element);
    if (converted==null || !p.isType(converted,element,element))
      throw new TypeError('Invalid span element');
    return converted;
  }
  if (initialized) for (let i=0;i<items.length;i++) {
    p.tick();
    items[i] = store(items[i]);
  }
  function view(start,length,readonly) {
    const value = deferred(function*() {
      for (let i=0;i<length;i++) yield read(start+i);
    });
    function access(readOnly) {
      const type = (readOnly ? 'ReadOnlySpan<' : 'Span<')+element+'>';
      function slice(offset,count) {
        if (count===undefined && Number.isSafeInteger(offset)) count = length-offset;
        if (!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(count) ||
            count<0 || offset+count>length)
          throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid span slice.'});
        return view(start+offset,count,readOnly);
      }
      function at(index) {
        if (!Number.isSafeInteger(index) || index<0 || index>=length)
          throw new Thrown({Name:'IndexOutOfRangeException',Message:'Span index outside bounds.'});
        const ref = {type:element,get:()=>read(start+index)};
        if (!readOnly) ref.set = v=>write(start+index,store(v));
        return ref;
      }
      function fill(item) {
        const stored = store(item);
        for (let i=0;i<length;i++) { p.tick(); write(start+i,stored); }
      }
      function member(name) {
        switch (name) {
          case 'Length': return {type:'int',get:()=>length};
          case 'IsEmpty': return {type:'bool',get:()=>length===0};
          case 'Slice': return {result:type,get:()=>slice};
          case 'ToArray': return {result:element+'[]',get:()=>()=>{
            const copy = [];
            for (let i=0;i<length;i++) { p.tick(); copy.push(read(start+i)); }
            return Object.defineProperty(copy,arrayType,{value:element+'[]'});
          }};
          case 'Fill': case 'Clear':
            if (readOnly) throw new TypeError('Read-only span');
            return {get:()=>name==='Fill' ? fill : ()=>fill(initial)};
        }
      }
      return {type,length,at,slice,member};
    }
    const readOnly = access(true);
    const writable = readonly ? readOnly : access(false);
    views.set(value,receiverType=>simple(receiverType)==='ReadOnlySpan' ? readOnly : writable);
    return value;
  }
  return view(0,items.length,simple(type)==='ReadOnlySpan');
}

export function spanAccess(value,type) {
  return views.get(value)?.(type);
}

export function arraySpan(runtime,items,element,type) {
  if (!elements.has(simple(element))) throw new TypeError('Expected primitive span elements');
  const p = {tick:runtime.tick,convert,defaultValue,isType:primitiveMatch};
  return managedSpan(p,items,element,type,false,true);
}
