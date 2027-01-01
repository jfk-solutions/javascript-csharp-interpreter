import {deferred,isArray,listStates} from '../clr/sequence.js';
import {simple,convert,primitiveMatch,defaultValue} from './types.js';
import {Thrown,makeException} from './errors.js';
import {boxedAt,markBox} from './boxing.js';
import {canonical} from './generics.js';
import {withCallContext} from './host.js';

const elements = new Set(['bool','char','sbyte','byte','short','ushort','int','uint',
  'long','ulong','nint','nuint','float','double','decimal']);
const arrayType = Symbol.for('csharp.arrayType');
const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;
const arrayLength = value=>Array.isArray(value) ? Object.getOwnPropertyDescriptor(value,'length').value : typedLength.call(value);
const views = new WeakMap();
const readOnlyChars = /^(?:System\.)?ReadOnlySpan<(?:char|(?:System\.)?Char)>$/;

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
  const boxes = arrayBacked && ['object','dynamic'].includes(simple(element)) ? items : undefined;
  function write(index,value,hint) {
    if (arrayBacked && !Object.getOwnPropertyDescriptor(items,index)?.writable)
      throw new TypeError('Expected writable array data');
    // Each array slot owns its struct storage. Reference and boxed elements
    // retain identity, even when Fill writes the same object many times.
    items[index] = arrayBacked && p.copyValue ? p.copyValue(value,element) : value;
    if (boxes) markBox(items,index,hint?.boxedType ?? hint?.type);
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
  return spanViews({length:arrayBacked ? arrayLength(items) : items.length,element,read,write,store,tick:p.tick,defaultValue:p.defaultValue,
    copyValue:p.copyValue,boxes},
    simple(type)==='ReadOnlySpan');
}

// Inline arrays own typed storage cells. Keep the cells live through slices.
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
  function view(start,length,readonly,direct=false) {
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
        const ref = {type:element,readonly:readOnly,get:()=>{
          const value = read(start+index);
          // A mutating method on a readonly struct receiver runs on a
          // defensive copy. Writable views still return the live location.
          return readOnly && copyValue ? copyValue(value,element) : value;
        }};
        if (storage.boxes) Object.defineProperty(ref,'boxedType',{
          get:()=>boxedAt(storage.boxes,start+index),
          set:readOnly ? undefined : type=>markBox(storage.boxes,start+index,type)
        });
        if (!readOnly) ref.set = (value,type,boxedType)=>{
          const stored = store(value);
          write(start+index,storage.boxes && copyValue && type ? copyValue(stored,type) : stored,{type,boxedType});
        };
        return ref;
      }
      function fill(item,hint) {
        const value = store ? store(item) : item;
        const stored = storage.boxes && copyValue && hint?.type ? copyValue(value,hint.type) : value;
        for (let i=0;i<length;i++) { tick?.(); write(start+i,stored,hint); }
      }
      function reverse() {
        const boxed = ['object','dynamic'].includes(simple(element));
        for (let i=0,j=length-1;i<j;i++,j--) {
          tick?.();
          const left = at(i), right = at(j);
          const before = copyValue ? copyValue(left.get(),element) : left.get();
          const after = right.get();
          const beforeBox = boxed && left.boxedType, afterBox = boxed && right.boxedType;
          left.set(after);
          right.set(before);
          if (boxed) {
            left.boxedType = afterBox;
            right.boxedType = beforeBox;
          }
        }
      }
      function toArray() {
        const copy = [];
        for (let i=0;i<length;i++) {
          tick?.();
          const cell = slot?.(start+i);
          const value = cell ? cell.get() : read(start+i);
          copy.push(copyValue ? copyValue(value,element) : value);
          const box = cell?.boxedType ?? (storage.boxes && boxedAt(storage.boxes,start+i));
          if (box) markBox(copy,i,box);
        }
        return Object.defineProperty(copy,arrayType,{value:element+'[]'});
      }
      function copyTo(destination,hint,attempt) {
        const target = spanAccess(destination,hint?.type);
        if (target) {
          if (target.type.startsWith('ReadOnlySpan<')) throw new TypeError('Read-only span');
          if (canonical(target.type)!==canonical('Span<'+element+'>'))
            throw new TypeError('Incompatible span element type');
        } else if (destination != null) {
          if (!isArray(destination) || listStates.has(destination)) throw new TypeError('Expected writable span');
          const type = Object.getOwnPropertyDescriptor(destination,arrayType)?.value;
          if (type !== undefined && canonical(type)!==canonical(element+'[]'))
            throw new TypeError('Incompatible span element type');
        }
        const capacity = target ? target.length : destination == null ? 0 : arrayLength(destination);
        if (length > capacity) {
          if (attempt) return false;
          throw new Thrown(makeException('ArgumentException','Destination is too short.'));
        }
        // Even separate views (including host typed arrays) can overlap.
        // Snapshot before the first write, honoring the managed array limit.
        if (length > 100000) throw new RangeError('Invalid array size');
        const values = toArray();
        const boxed = ['object','dynamic'].includes(simple(element));
        const typed = !target && ArrayBuffer.isView(destination);
        for (let i=0;i<length;i++) {
          tick?.();
          if (target) {
            const ref = target.at(i);
            ref.set(values[i]);
            if (boxed) ref.boxedType = boxedAt(values,i);
          } else {
            if (!Object.getOwnPropertyDescriptor(destination,i)?.writable)
              throw new TypeError('Expected writable array data');
            if (typed && !['number','bigint','boolean','string'].includes(typeof values[i]))
              throw new TypeError('Expected primitive array data');
            destination[i] = values[i];
            if (boxed) markBox(destination,i,boxedAt(values,i));
          }
        }
        if (attempt) return true;
      }
      function member(name) {
        switch (name) {
          case 'ToString':
            if (simple(element)!=='char') return;
            return {result:'string',get:()=>()=>{
              if (length>1048576) throw new RangeError('String length limit');
              if (storage.text!==undefined) return storage.text.slice(start,start+length);
              // Read on invocation so a writable backing store remains live.
              // Never coerce malformed host array entries to strings.
              let text = '';
              for (let i=0;i<length;i++) {
                tick?.();
                const ch = read(start+i);
                if (typeof ch!=='string' || ch.length!==1) throw new TypeError('Expected a character');
                text += ch;
              }
              return text;
            }};
          case 'Length': return {type:'int',get:()=>length};
          case 'IsEmpty': return {type:'bool',get:()=>length===0};
          case 'Slice': return {result:type,get:()=>slice};
          case 'Reverse':
            if (readOnly) throw new TypeError('Read-only span');
            return {result:'void',get:()=>reverse};
          case 'ToArray': return {result:element+'[]',get:()=>toArray};
          case 'CopyTo': case 'TryCopyTo': {
            const attempt = name==='TryCopyTo';
            return {result:attempt ? 'bool' : 'void',get:()=>withCallContext(
              value=>copyTo(value,undefined,attempt),(_,[hint],value)=>copyTo(value,hint,attempt))};
          }
          case 'Fill': case 'Clear':
            if (readOnly) throw new TypeError('Read-only span');
            if ((slot || storage.boxes) && name==='Fill')
              return {get:()=>withCallContext(item=>fill(item),(_,[hint],item)=>fill(item,hint))};
            return {get:()=>name==='Fill' ? fill : ()=>fill(initial(element))};
        }
      }
      return {type,length,at,slice,member};
    }
    const readOnly = access(true);
    if (direct) return readOnly;
    const value = deferred(function*() {
      for (let i=0;i<length;i++) yield read(start+i);
    });
    const writable = readonly ? readOnly : access(false);
    views.set(value,receiverType=>simple(receiverType)==='ReadOnlySpan' ? readOnly : writable);
    return value;
  }
  return view(0,size,readonly,storage.text!==undefined);
}

export function spanAccess(value,type,tick) {
  // String APIs keep their existing primitive representation. When a
  // declaration asks for a span, expose an immutable UTF-16 view of it.
  if (tick && typeof value==='string' && readOnlyChars.test(type))
    return spanViews({length:value.length,element:'char',text:value,read:i=>value[i],tick},true);
  return views.get(value)?.(type);
}

export function arraySpan(runtime,items,element,type) {
  const p = {tick:runtime.tick,convert,defaultValue:runtime.defaultValue ?? defaultValue,
    isType:runtime.isType ?? primitiveMatch,copyValue:runtime.copyValue};
  return managedSpan(p,items,element,type,false,true);
}
