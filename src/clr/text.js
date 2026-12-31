import { encodings, encodingClasses } from './encoding.js';
import { format, registerFormatter, strings, typedComposite } from './system/strings.js';
import { withArgumentTypes } from '../runtime/host.js';
import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { spanAccess } from '../runtime/spans.js';
import { deferred, integer, isArray } from './sequence.js';

const limit = 1048576;
const indexers = new WeakMap();
const owners = new WeakMap();
const runes = new WeakSet();
const current = new WeakMap();
export const isStringBuilder = (value,context) => owners.has(value) && owners.get(value) === context;

function fail(Name,Message) { throw new Thrown({Name,Message}); }

function validScalar(code) {
  return Number.isInteger(code) && code>=0 && code<=0x10ffff && !(code>=0xd800 && code<=0xdfff);
}

function runeFactory(tag) {
  return (value=0,low)=>{
    let code = value;
    if (low!==undefined) {
      code = (character(value)+character(low)).codePointAt(0);
      if (code<0x10000) fail('ArgumentOutOfRangeException','Invalid surrogate pair');
    } else if (typeof value==='string') code = character(value).charCodeAt(0);
    if (!validScalar(code)) fail('ArgumentOutOfRangeException','Invalid Unicode scalar');
    const rune = Object.freeze({
      Value:code,IsAscii:code<128,IsBmp:code<65536,
      Utf16SequenceLength:code<65536?1:2,
      Utf8SequenceLength:code<128?1:code<2048?2:code<65536?3:4,
      ToString:()=>String.fromCodePoint(code),
      Equals:other=>runes.has(other) && code===other.Value,
      GetHashCode:()=>code
    });
    runes.add(rune);
    registerFormatter(rune,rune.ToString);
    tag?.(rune,'Rune','System.Text.Rune');
    return rune;
  };
}

// GetChunks and EnumerateRunes both support explicit cursor advancement
// and independent foreach loops. Never materialize one object per scalar.
function enumerator(factory) {
  let iterator, item, started = false;
  const sequence = deferred(factory,{
    MoveNext() {
      iterator ??= factory();
      const step = iterator.next();
      if (step.done) return false;
      item = step.value;
      started = true;
      return true;
    }
  });
  current.set(sequence,()=>{
    if (!started) fail('InvalidOperationException','Enumeration has not started');
    return item;
  });
  return sequence;
}

function character(value) {
  if (typeof value !== 'string' || value.length !== 1) throw new TypeError('Expected a character');
  return value;
}

function dataAt(source,index) {
  const descriptor = Object.getOwnPropertyDescriptor(source,index);
  if (!descriptor) throw new RangeError('Missing array element');
  if (!Object.hasOwn(descriptor,'value')) throw new TypeError('Expected array data');
  return descriptor;
}

function charSpan(value,hint) {
  const span = spanAccess(value,hint);
  if (span && !/<(?:char|(?:System\.)?Char)>$/.test(span.type))
    throw new TypeError('Expected a character span');
  return span;
}

// This builder stores one contiguous string. A chunk therefore needs no
// character copy until the caller explicitly requests a writable array.
function chunk(value,tick) {
  const memory = Object.freeze({
    Length:value.length,IsEmpty:value.length===0,Span:value,
    ToString:()=>value,
    Slice:(start,count)=>chunk(value.slice(start,sliceEnd(value.length,start,count)),tick),
    ToArray() {
      const chars = [];
      for (let i=0;i<value.length;i++) { tick(); chars.push(value[i]); }
      return Object.defineProperty(chars,Symbol.for('csharp.arrayType'),{value:'char[]'});
    }
  });
  registerFormatter(memory,()=>value);
  return memory;
}

function range(length,start,count) {
  integer(start,length);
  integer(count,length-start);
  return start+count;
}

function sliceEnd(length,start,count) {
  if (count !== undefined) return range(length,start,count);
  integer(start,length);
  return length;
}

function StringBuilder(args, tick, join, rune, newLine = '\n') {
  const [initial,second,count,last] = args;
  if (args.length > 2 && (args.length !== 4 || typeof initial === 'number'))
    throw new TypeError('Invalid StringBuilder constructor arguments');
  let max = 2147483647;
  let text = '', capacity;
  if (typeof initial === 'number') {
    capacity = initial;
    if (args.length > 1) {
      max = integer(second,max);
      if (!max) throw new RangeError('Expected a positive maximum capacity');
    }
  } else {
    text = format(initial);
    if (args.length === 4) {
      text = text.slice(second,range(text.length,second,count));
      capacity = last;
    } else capacity = second ?? 0;
  }
  const bound = Math.min(max,limit);
  integer(capacity,bound);
  capacity = Math.max(text.length,capacity || Math.min(16,max));

  function grow(length) {
    integer(length,bound);
    if (length > capacity)
      capacity = Math.min(bound,Math.max(length,capacity+Math.min(capacity,8000)));
  }

  function piece(value,start = 0,count,maximum = bound) {
    const span = charSpan(value);
    if (!span && !isArray(value)) {
      const source = format(value);
      return source.slice(start,sliceEnd(source.length,start,count));
    }
    const end = sliceEnd(span?.length ?? value.length,start,count);
    integer(end-start,maximum);
    let chars = '';
    for (let i=start; i<end; i++) {
      tick();
      chars += character(span ? span.at(i).get() : dataAt(value,i).value);
    }
    return chars;
  }

  function repeat(value,count) {
    integer(count,limit);
    integer(text.length+value.length*count,bound);
    return value.repeat(count);
  }

  function append(value) {
    grow(text.length + value.length);
    text += value;
    return result;
  }

  function appendFormat(types,...values) {
    const index = typeof values[0] === 'string' ? 1 : 2;
    if (values.length===index+1 && Array.isArray(values[index])) {
      const source = values[index], items = [];
      integer(source.length,100000);
      for (let i=0;i<source.length;i++) {
        tick();
        items.push(dataAt(source,i).value);
      }
      values[index] = items;
    }
    return append(typedComposite(types,...values));
  }

  function scalarAt(index) {
    if (!Number.isSafeInteger(index) || index<0 || index>=text.length)
      fail('ArgumentOutOfRangeException','Invalid character index');
    return text.codePointAt(index);
  }

  function copyTo(types,start,destination,index,count) {
    const span = charSpan(destination,types[1]);
    if (span?.type.startsWith('ReadOnlySpan')) throw new TypeError('Expected a writable character span');
    if (!span && !Array.isArray(destination)) throw new TypeError('Expected a character array or span');
    const type = Object.getOwnPropertyDescriptor(destination,Symbol.for('csharp.arrayType'))?.value;
    if (type !== undefined && !['char[]','Char[]','System.Char[]'].includes(type))
      throw new TypeError('Expected a character array');
    if (count === undefined) { count = index; index = 0; }
    else if (span) throw new TypeError('Expected a source index, destination span and count');
    range(text.length,start,count);
    range(span?.length ?? destination.length,index,count);
    for (let i=0;i<count;i++) {
      tick();
      if (span) span.at(i).set(text[start+i]);
      else {
        if (!dataAt(destination,index+i).writable) throw new TypeError('Expected writable character data');
        destination[index+i] = text[start+i];
      }
    }
  }

  const result = {
    get MaxCapacity() { return max; },
    get Capacity() { return capacity; },
    set Capacity(value) {
      if (integer(value,bound) < text.length) throw new RangeError('Capacity below length');
      capacity = value;
    },
    EnsureCapacity(value) {
      capacity = Math.max(capacity,integer(value,bound));
      return capacity;
    },
    get Length() { return text.length; },
    set Length(length) {
      grow(length);
      text = text.slice(0, length).padEnd(length, '\0');
    },
    Append(value,start,count) {
      return append(arguments.length === 2 ? repeat(character(value),start) : piece(value,start,count));
    },
    AppendLine: value => append(format(value) + newLine),
    AppendFormat:withArgumentTypes((...values)=>appendFormat([],...values),appendFormat),
    AppendJoin(separator,...values) {
      if (values.length===1 && isArray(values[0])) {
        const source = values[0];
        // A host-supplied array may contain accessors. Joining a sequence
        // must never implicitly invoke those getters.
        values[0] = deferred(function*() {
          for (let i=0;i<source.length;i++) yield dataAt(source,i).value;
        });
      }
      // AppendJoin has params and sequence overloads, but no start/count
      // overload like String.Join. Keep separate arguments as one sequence.
      return append(join(separator,values.length===1 ? values[0] : values));
    },
    Remove(start, count) {
      const end = range(text.length,start,count);
      text = text.slice(0, start) + text.slice(end);
      return result;
    },
    Insert(index, value, start, count) {
      integer(index, text.length);
      const part = arguments.length === 3 ? repeat(format(value),start) : piece(value,start,count);
      grow(text.length + part.length);
      text = text.slice(0,index) + part + text.slice(index);
      return result;
    },
    Replace(oldValue,newValue,start = 0,count) {
      if (runes.has(oldValue) && runes.has(newValue)) {
        oldValue = oldValue.ToString();
        newValue = newValue.ToString();
      }
      if (charSpan(oldValue)) oldValue = piece(oldValue,0,undefined,limit);
      if (charSpan(newValue)) newValue = piece(newValue,0,undefined,limit);
      if (typeof oldValue !== 'string' || !oldValue || (newValue != null && typeof newValue !== 'string'))
        throw new TypeError('Expected a nonempty search string and a string replacement');
      newValue ??= '';
      const end = sliceEnd(text.length,start,count);
      // Literal, nonoverlapping matches. Check the final length incrementally
      // before constructing a potentially much larger replacement.
      let output = '', cursor = start, length = text.length;
      while (cursor + oldValue.length <= end) {
        const found = text.indexOf(oldValue,cursor);
        if (found < 0 || found + oldValue.length > end) break;
        tick();
        length = integer(length + newValue.length - oldValue.length,bound);
        output += text.slice(cursor,found) + newValue;
        cursor = found + oldValue.length;
      }
      grow(length);
      text = text.slice(0,start) + output + text.slice(cursor);
      return result;
    },
    CopyTo:withArgumentTypes((...args)=>copyTo([],...args),copyTo),
    Equals(other) {
      if (owners.has(other)) return text === other.ToString();
      if (typeof other === 'string') return text === other;
      const span = charSpan(other);
      if (!span || span.length!==text.length) return false;
      for (let i=0;i<text.length;i++) {
        tick();
        if (text[i]!==span.at(i).get()) return false;
      }
      return true;
    },
    GetChunks() {
      const snapshot = text;
      return enumerator(function*() { yield chunk(snapshot,tick); });
    },
    GetRuneAt(index) {
      const code = scalarAt(index);
      if (!validScalar(code)) fail('ArgumentException','Invalid Unicode scalar at index');
      return rune(code);
    },
    TryGetRuneAt(index,out) {
      if (!isReference(out) || out.modifier!=='out') throw new TypeError('Expected an out argument');
      const code = scalarAt(index), valid = validScalar(code);
      out.set(rune(valid ? code : 0));
      return valid;
    },
    EnumerateRunes() {
      const snapshot = text;
      return enumerator(function*() {
        for (const ch of snapshot) {
          tick();
          const code = ch.codePointAt(0);
          yield rune(validScalar(code) ? code : 0xfffd);
        }
      });
    },
    Clear() {
      text = '';
      return result;
    },
    ToString(start = 0, count) {
      return text.slice(start,sliceEnd(text.length,start,count));
    }
  };
  indexers.set(result,index=>{
    integer(index,text.length-1);
    return {type:'char',property:true,get:()=>text[index],set:value=>{
      integer(index,text.length-1);
      text = text.slice(0,index) + character(value) + text.slice(index+1);
    }};
  });
  registerFormatter(result,()=>text);
  return Object.freeze(result);
}

export function text(context = {}) {
  const { tick = () => {}, environment } = context;
  const Encoding = encodings(tick);
  const constructors = encodingClasses(tick);
  const inherited = {};
  function tagEncoding(value,name) {
    context.tag?.(value,name,'System.Text.'+name,'Encoding','System.Text.Encoding');
    return value;
  }
  for (const [name,create] of Object.entries(constructors)) {
    // Keep distinct type identities even though these static members are inherited.
    inherited[name] = Object.freeze({...Encoding});
    constructors[name] = (...args) => tagEncoding(create(...args),name);
  }
  for (const name of ['ASCII','UTF8','Unicode']) tagEncoding(Encoding[name],name+'Encoding');
  tagEncoding(Encoding.BigEndianUnicode,'UnicodeEncoding');
  tagEncoding(Encoding.Default,'UTF8Encoding');
  tagEncoding(Encoding.Latin1,'Encoding');
  const { Join } = strings(tick);
  const rune = runeFactory(context.tag);
  function createBuilder(...args) {
    const builder = StringBuilder(args,tick,Join,rune,environment?.newLine);
    owners.set(builder,context);
    context.tag?.(builder,'StringBuilder','System.Text.StringBuilder');
    return builder;
  }
  function moveChunks(source) {
    if (source==null) fail('ArgumentNullException','Missing source builder');
    if (!isStringBuilder(source,context)) throw new TypeError('Expected a local StringBuilder');
    const target = createBuilder(source.Capacity,source.MaxCapacity);
    target.Capacity = source.Capacity;
    target.Append(source);
    source.Clear().Capacity = 0;
    return target;
  }
  return {
    globals: { Encoding, ...inherited,
      StringBuilder:Object.freeze({MoveChunks:moveChunks}),
      Rune:Object.freeze({IsValid:validScalar,ReplacementChar:rune(0xfffd)}),
      NormalizationForm: Object.freeze({FormC:1,FormD:2,FormKC:5,FormKD:6}) },
    classes: { ...constructors, StringBuilder:createBuilder, Rune:rune },
    defaults: { Rune:()=>rune(0) },
    member(value,key,context) {
      if (context?.index) return indexers.get(value)?.(key);
      if (key==='Current' && current.has(value)) return {get:current.get(value)};
    }
  };
}
