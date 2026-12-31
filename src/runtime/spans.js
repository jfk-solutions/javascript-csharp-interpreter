import {deferred} from '../clr/sequence.js';
import {simple,convert,primitiveMatch,defaultValue} from './types.js';
import {Thrown} from './errors.js';
import {markBox} from './boxing.js';
import {withCallContext} from './host.js';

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
    if (value === null && arrayBacked && (p.defaultValue ?? defaultValue)(element) === null) return null;
    const converted = p.convert(value,element);
    if (converted==null || !p.isType(converted,element,element))
      throw new TypeError('Invalid span element');
    return converted;
  }
  if (initialized) for (let i=0;i<items.length;i++) {
    p.tick();
    items[i] = store(items[i]);
  }
  return spanViews({length:items.length,element,read,write,store,tick:p.tick,defaultValue:p.defaultValue,copyValue:p.copyValue},
    simple(type)==='ReadOnlySpan');
}

// Inline arrays own typed storage cells. Keep the cells live through slices;
// only ToArray materializes a detached copy of their values.
export function inlineSpan(access,readonly=false) {
  const {length,element,at,tick,copyValue,defaultValue} = access;
  const boxed = ['object','dynamic'].includes(simple(element));
  function write(index,value,hint) {
    const cell = at(index);
    cell.set(value,hint?.type);
    if (boxed) cell.boxedType = hint?.boxedType ?? hint?.type;
  }
  return spanViews({length,element,at,tick,copyValue,defaultValue,read:index=>at(index).get(),write},readonly);
}

function spanViews(storage,readonly) {
  const {length:size,element,read,write,store,at:slot,tick,copyValue,defaultValue:initial=defaultValue} = storage;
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
        if (slot) {
          const cell = slot(start+index);
          if (!readOnly) return cell;
          return {
            type:element,typeOwner:cell.typeOwner,readonly:true,
            get:()=>copyValue ? copyValue(cell.get(),element) : cell.get(),
            get boxedType() { return cell.boxedType; }
          };
        }
        const ref = {type:element,get:()=>read(start+index)};
        if (!readOnly) ref.set = v=>write(start+index,store(v));
        return ref;
      }
      function fill(item,hint) {
        const stored = store ? store(item) : item;
        for (let i=0;i<length;i++) { tick?.(); write(start+i,stored,hint); }
      }
      function member(name) {
        switch (name) {
          case 'Length': return {type:'int',get:()=>length};
          case 'IsEmpty': return {type:'bool',get:()=>length===0};
          case 'Slice': return {result:type,get:()=>slice};
          case 'ToArray': return {result:element+'[]',get:()=>()=>{
            const copy = [];
            for (let i=0;i<length;i++) {
              tick?.();
              const cell = slot?.(start+i);
              const value = cell ? cell.get() : read(start+i);
              copy.push(copyValue ? copyValue(value,element) : value);
              if (cell?.boxedType) markBox(copy,i,cell.boxedType);
            }
            return Object.defineProperty(copy,arrayType,{value:element+'[]'});
          }};
          case 'Fill': case 'Clear':
            if (readOnly) throw new TypeError('Read-only span');
            if (slot && name==='Fill')
              return {get:()=>withCallContext(item=>fill(item),(_,[hint],item)=>fill(item,hint))};
            return {get:()=>name==='Fill' ? fill : ()=>fill(initial(element))};
        }
      }
      return {type,length,at,slice,member};
    }
    const readOnly = access(true);
    const writable = readonly ? readOnly : access(false);
    views.set(value,receiverType=>simple(receiverType)==='ReadOnlySpan' ? readOnly : writable);
    return value;
  }
  return view(0,size,readonly);
}

export function spanAccess(value,type) {
  return views.get(value)?.(type);
}

export function arraySpan(runtime,items,element,type) {
  const p = {tick:runtime.tick,convert,defaultValue:runtime.defaultValue ?? defaultValue,
    isType:runtime.isType ?? primitiveMatch,copyValue:runtime.copyValue};
  return managedSpan(p,items,element,type,false,true);
}
