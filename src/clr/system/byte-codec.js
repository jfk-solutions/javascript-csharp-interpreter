import { Thrown, makeException } from '../../runtime/errors.js';
import { inferOutType, isReference } from '../../runtime/references.js';
import { spanAccess } from '../../runtime/spans.js';
import { withArgumentTypes } from '../../runtime/host.js';

const upper = '0123456789ABCDEF', lower = '0123456789abcdef';
const limit = 1048576;
const arrayType = Symbol.for('csharp.arrayType');
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const typedLength = Object.getOwnPropertyDescriptor(typedArray,'length').get;
const typedKind = Object.getOwnPropertyDescriptor(typedArray,Symbol.toStringTag).get;
const byteTypes = new Set(['byte[]','Byte[]','System.Byte[]']);
const charTypes = new Set(['char[]','Char[]','System.Char[]']);
const fail = (name,message,param)=>{ throw new Thrown(makeException(name,message,null,param)); };
const range = param=>fail('ArgumentOutOfRangeException','Invalid array range',param);
const typed = fn=>withArgumentTypes((...args)=>fn([],...args),fn);
export const byteArray = items=>Object.defineProperty(items,arrayType,{value:'byte[]'});

function buffer(value,type,hint,writing=false) {
  if (value == null) fail('ArgumentNullException','Missing buffer','value');
  const span = spanAccess(value,hint);
  if (span) {
    const expected = type === 'byte' ? /<(?:byte|(?:System\.)?Byte)>$/ : /<(?:char|(?:System\.)?Char)>$/;
    if (!expected.test(span.type)) throw new TypeError('Unexpected span type');
    if (writing && span.type.startsWith('ReadOnlySpan<')) throw new TypeError('Read-only span');
    return {length:span.length,get:i=>span.at(i).get(),set:(i,v)=>span.at(i).set(v)};
  }
  // Host-provided typed arrays can shadow length or Symbol.toStringTag.
  // Read their actual view bounds, including the offset of a subarray.
  let length;
  if (Array.isArray(value)) {
    const declared = Object.getOwnPropertyDescriptor(value,arrayType)?.value;
    if (declared !== undefined && !(type === 'byte' ? byteTypes : charTypes).has(declared))
      throw new TypeError('Incompatible array element type');
    length = Object.getOwnPropertyDescriptor(value,'length').value;
  } else if (type === 'byte' && typedKind.call(value) === 'Uint8Array') {
    length = typedLength.call(value);
  } else throw new TypeError('Expected an array or span');
  return {
    length,
    get:i=>Object.getOwnPropertyDescriptor(value,i)?.value,
    set(i,v) {
      if (!Object.getOwnPropertyDescriptor(value,i)?.writable) throw new TypeError('Expected writable data');
      value[i] = v;
    }
  };
}
function slice(input,offset,length) {
  if (!Number.isSafeInteger(offset) || offset < 0) range('offset');
  if (!Number.isSafeInteger(length) || length < 0) range('length');
  if (offset > input.length-length) range('offset');
  return {length,get:i=>input.get(offset+i)};
}
function byte(value) {
  if (!Number.isInteger(value) || value<0 || value>255) throw new TypeError('Expected a byte');
  return value;
}
// Take an owned copy before handing bytes to an external codec. Apply the
// same view bounds and element checks used by BitConverter and Convert.
export function copyBytes(tick,value,offset=0,count) {
  const input = buffer(value,'byte');
  if (!Number.isSafeInteger(offset) || offset<0) range('offset');
  if (count===undefined) count = input.length-offset;
  if (!Number.isSafeInteger(count) || count<0 || offset>input.length-count)
    fail('ArgumentException','Range exceeds the byte array.');
  if (count>limit) throw new RangeError('Byte buffer limit');
  const result = new Uint8Array(count);
  for (let i=0;i<count;i++) {
    tick();
    result[i] = byte(input.get(offset+i));
  }
  return result;
}
function bitInput(bytes,start,count) {
  const source = buffer(bytes,'byte');
  if (start === undefined) {
    if (source.length < count) range('value');
    return source;
  }
  if (!Number.isSafeInteger(start) || start < 0 || start >= source.length) range('startIndex');
  if (count > source.length-start) fail('ArgumentException','Insufficient bytes for value','value');
  return slice(source,start,count);
}
export function read(bytes,start,count) {
  const source = bitInput(bytes,start,count);
  let value = 0;
  for (let i=count-1;i>=0;i--) value = value*256+byte(source.get(i));
  return value;
}
export function bitView(bytes,start,count) {
  const source = bitInput(bytes,start,count);
  const data = new DataView(new ArrayBuffer(count));
  for (let i=0;i<count;i++) data.setUint8(i,byte(source.get(i)));
  return data;
}
export function byteDestinationLength(target) {
  return buffer(target,'byte',undefined,true).length;
}
export function writeBuffer(tick,target,type,hint,items,offset=0) {
  const dest = buffer(target,type,hint,true);
  if (!Number.isSafeInteger(offset) || offset < 0) range('offsetOut');
  if (items.length > dest.length-offset) return false;
  for (let i=0;i<items.length;i++) {
    tick();
    dest.set(offset+i,items[i]);
  }
  return true;
}
function encodeHex(tick,input,digits,separator='') {
  if (input.length*(2+separator.length)-separator.length > limit) throw new RangeError('String limit');
  let result = '';
  for (let i=0;i<input.length;i++) {
    tick();
    const b = byte(input.get(i));
    result += (i ? separator : '')+digits[b>>>4]+digits[b&15];
  }
  return result;
}
export function bitString(tick,bytes,start=0,length) {
  const input = buffer(bytes,'byte');
  if (!Number.isSafeInteger(start) || (start >= input.length && start !== 0)) range('startIndex');
  return encodeHex(tick,slice(input,start,length === undefined ? input.length-start : length),upper,'-');
}
function chars(value) {
  if (typeof value === 'string') return {length:value.length,get:i=>value[i]};
  return buffer(value,'char');
}
function decodeHex(tick,value) {
  const input = typeof value === 'string' || /<(?:char|(?:System\.)?Char)>$/.test(spanAccess(value)?.type) ||
    Array.isArray(value) && charTypes.has(Object.getOwnPropertyDescriptor(value,arrayType)?.value) ?
    chars(value) : buffer(value,'byte');
  if (input.length > limit) throw new RangeError('String limit');
  if (input.length%2) fail('FormatException','Expected an even number of hex digits');
  function digit(v) {
    const c = typeof v === 'string' && v.length === 1 ? v.charCodeAt(0) : byte(v);
    if (c>=48 && c<=57) return c-48;
    if (c>=65 && c<=70) return c-55;
    if (c>=97 && c<=102) return c-87;
    fail('FormatException','Invalid hexadecimal character');
  }
  const result = [];
  for (let i=0;i<input.length;i+=2) {
    tick();
    result.push((digit(input.get(i))<<4)|digit(input.get(i+1)));
  }
  return byteArray(result);
}

function encode64(tick,input,options=0) {
  if (options !== 0 && options !== 1) fail('ArgumentException','Invalid Base64 formatting options');
  const size = Math.ceil(input.length/3)*4;
  if (size+options*2*Math.floor((size-1)/76)>limit) throw new RangeError('String limit');
  let raw = '';
  for (let i=0;i<input.length;i++) {
    tick();
    raw += String.fromCharCode(byte(input.get(i)));
  }
  const text = btoa(raw);
  return options ? text.replace(/.{76}(?=.)/g,'$&\r\n') : text;
}
function decode64(tick,input,attempt=false) {
  if (input.length>limit) throw new RangeError('String limit');
  let text = '';
  for (let i=0;i<input.length;i++) {
    tick();
    const c = input.get(i);
    if (typeof c !== 'string' || c.length !== 1) throw new TypeError('Expected a character');
    if (!' \t\r\n'.includes(c)) text += c;
  }
  if (text.length%4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    if (attempt) return null;
    fail('FormatException','Invalid base64 string');
  }
  return byteArray(Array.from(atob(text),c=>c.charCodeAt(0)));
}

export function byteCodec(tick) {
  function attempt(target,type,hint,out,data) {
    if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
    if (out.type && !['var','int','Int32','System.Int32'].includes(out.type)) throw new TypeError('Expected out int');
    inferOutType(out,'int');
    const success = data !== null && writeBuffer(tick,target,type,hint,data);
    out.set(success ? data.length : 0,'int');
    return success;
  }
  const hex = digits=>(bytes,...args)=>{
    const source = buffer(bytes,'byte');
    if (args.length && args.length!==2) throw new TypeError('Expected offset and length');
    return encodeHex(tick,args.length ? slice(source,...args) : source,digits);
  };
  const tryHex = digits=>typed((types,data,dest,out)=>attempt(dest,'char',types[1],out,hex(digits)(data)));
  const tryDecode = typed((types,data,dest,out)=>attempt(dest,'byte',types[1],out,decode64(tick,chars(data),true)));
  return {
    ToHexString:hex(upper),ToHexStringLower:hex(lower),
    TryToHexString:tryHex(upper),TryToHexStringLower:tryHex(lower),
    FromHexString(value) {
      if (arguments.length !== 1) throw new TypeError('Expected one hex input');
      return decodeHex(tick,value);
    },
    ToBase64String(bytes,...args) {
      const source = buffer(bytes,'byte');
      if (args.length>3) throw new TypeError('Invalid Base64 argument count');
      return args.length<2 ? encode64(tick,source,args[0]) : encode64(tick,slice(source,args[0],args[1]),args[2]);
    },
    FromBase64String(value) {
      if (value != null && typeof value !== 'string') throw new TypeError('Expected a base64 string');
      return decode64(tick,chars(value));
    },
    ToBase64CharArray(bytes,start,length,dest,offset,options) {
      const text = encode64(tick,slice(buffer(bytes,'byte'),start,length),options);
      if (!writeBuffer(tick,dest,'char',undefined,text,offset)) range('offsetOut');
      return text.length;
    },
    FromBase64CharArray:(data,start,length)=>decode64(tick,slice(chars(data),start,length)),
    TryToBase64Chars:typed((types,data,dest,out,options)=>
      attempt(dest,'char',types[1],out,encode64(tick,buffer(data,'byte'),options))),
    TryFromBase64Chars:tryDecode,TryFromBase64String:tryDecode
  };
}
