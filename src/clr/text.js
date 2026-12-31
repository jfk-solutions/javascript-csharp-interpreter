import { encodings, encodingClasses } from './encoding.js';
import { format, registerFormatter, strings, typedComposite } from './system/strings.js';
import { withArgumentTypes } from '../runtime/host.js';
import { integer, isArray, itemAt } from './sequence.js';

const limit = 1048576;
const indexers = new WeakMap();
const owners = new WeakMap();
export const isStringBuilder = (value,context) => owners.has(value) && owners.get(value) === context;

function character(value) {
  if (typeof value !== 'string' || value.length !== 1) throw new TypeError('Expected a character');
  return value;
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

function StringBuilder(args, tick, join, newLine = '\n') {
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

  function piece(value,start = 0,count) {
    if (!isArray(value)) {
      const source = format(value);
      return source.slice(start,sliceEnd(source.length,start,count));
    }
    const end = sliceEnd(value.length,start,count);
    integer(end-start,bound);
    let chars = '';
    for (let i=start; i<end; i++) {
      tick();
      chars += character(itemAt(value,i));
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
    AppendFormat: withArgumentTypes(
      (...values) => append(typedComposite([], ...values)),
      (types,...values) => append(typedComposite(types, ...values))),
    AppendJoin: (...values) => append(join(...values)),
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
    CopyTo(start,destination,index,count) {
      if (!Array.isArray(destination)) throw new TypeError('Expected a character array');
      range(text.length,start,count);
      range(destination.length,index,count);
      for (let i=0; i<count; i++) {
        tick();
        if (!Object.hasOwn(destination,index+i)) throw new RangeError('Missing array element');
        destination[index+i] = text[start+i];
      }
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
  return {
    globals: { Encoding, ...inherited,
      NormalizationForm: Object.freeze({FormC:1,FormD:2,FormKC:5,FormKD:6}) },
    classes: { ...constructors, StringBuilder: (...args) => {
      const builder = StringBuilder(args,tick,Join,environment?.newLine);
      owners.set(builder,context);
      return builder;
    } },
    member(value,key,context) {
      if (context?.index) return indexers.get(value)?.(key);
    }
  };
}
