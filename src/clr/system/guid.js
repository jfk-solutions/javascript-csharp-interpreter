import { Thrown } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';
import { withArgumentTypes } from '../../runtime/host.js';

// Preserve the host contract: GUIDs cross the JS boundary as lowercase D strings.
// Static result types distinguish them from strings with the same spelling.
const empty = '00000000-0000-0000-0000-000000000000';
const canonical = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]{32}$/;
export const guidType = type => ['Guid','System.Guid','Guid?','System.Guid?'].includes(type);
export const isGuidString = value => typeof value === 'string' && value.length === 36 && canonical.test(value);
const littleEndian = [3,2,1,0,5,4,7,6,8,9,10,11,12,13,14,15];
function fail(Name = 'FormatException') {
  throw new Thrown({Name,Message:'Invalid GUID value or format'});
}
function grouped(s) {
  return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
}
function parse(input,format) {
  if (typeof input !== 'string' || input.length > 1024) return;
  let s = input.trim().toLowerCase();
  if (format === undefined) {
    format = s.startsWith('(') ? 'P' : s.startsWith('{') ? s.includes(',') ? 'X' : 'B' :
      s.includes('-') ? 'D' : 'N';
  }
  if (typeof format !== 'string' || format.length !== 1) return;
  switch (format.toUpperCase()) {
    case 'N': return hex.test(s) ? grouped(s) : undefined;
    case 'D': return canonical.test(s) ? s : undefined;
    case 'B': case 'P': {
      const pair = format.toUpperCase() === 'B' ? '{}' : '()';
      if (s[0] !== pair[0] || s.at(-1) !== pair[1]) return;
      return parse(s.slice(1,-1),'D');
    }
    case 'X': {
      const parts = /^\{0x([\da-f]{1,8}),0x([\da-f]{1,4}),0x([\da-f]{1,4}),\{((?:0x[\da-f]{1,2},){7}0x[\da-f]{1,2})\}\}$/.exec(s.replace(/\s/g,''));
      if (!parts) return;
      const tail = parts[4].split(',').map(part => part.slice(2).padStart(2,'0')).join('');
      return grouped(parts[1].padStart(8,'0') + parts[2].padStart(4,'0') + parts[3].padStart(4,'0') + tail);
    }
  }
}
function required(input,format) {
  if (input == null || format === null) fail('ArgumentNullException');
  return parse(input,format) ?? fail();
}
function outArgument(out) {
  if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
  return out;
}
function tryParse(input,format,out) {
  const result = parse(input,format);
  outArgument(out).set(result ?? empty);
  return result !== undefined;
}
export function formatGuid(value,spec) {
  if (spec == null || spec === '') return value;
  if (typeof spec !== 'string' || spec.length !== 1) fail();
  switch (spec.toUpperCase()) {
    case 'D': return value;
    case 'B': return '{' + value + '}';
    case 'P': return '(' + value + ')';
    case 'N': return value.replaceAll('-','');
    case 'X': {
      const [a,b,c,d,e] = value.split('-');
      const tail = (d + e).match(/../g).map(part => '0x' + part);
      return '{0x' + a + ',0x' + b + ',0x' + c + ',{' + tail.join(',') + '}}';
    }
    default: fail();
  }
}
function bytes(value,bigEndian = false) {
  const parts = value.replaceAll('-','').match(/../g).map(pair => Number.parseInt(pair,16));
  const result = bigEndian ? parts : littleEndian.map(i => parts[i]);
  Object.defineProperty(result,Symbol.for('csharp.arrayType'),{value:'byte[]'});
  return result;
}
function byteArray(value) {
  return Array.isArray(value) || value instanceof Uint8Array;
}
function digits(n,width) {
  const limit = 16 ** width;
  if (!Number.isInteger(n) || n < (width === 2 ? 0 : -limit/2) || n >= limit)
    fail('ArgumentOutOfRangeException');
  return (n < 0 ? n + limit : n).toString(16).padStart(width,'0');
}
export function newGuid(...args) {
  if (!args.length) return empty;
  const [a,b,c,d] = args;
  if (a == null) fail('ArgumentNullException');
  if (args.length === 1 && typeof a === 'string') return required(a);
  if (args.length <= 2 && byteArray(a)) {
    if (a.length !== 16) fail('ArgumentException');
    return grouped(littleEndian.map((index,i) => digits(a[b ? i : index],2)).join(''));
  }
  if (args.length === 4 || args.length === 11) {
    const tail = args.length === 4 ? d : args.slice(3);
    if (tail == null) fail('ArgumentNullException');
    if (!byteArray(tail) || tail.length !== 8) fail('ArgumentException');
    let text = digits(a,8) + digits(b,4) + digits(c,4);
    for (let i=0;i<8;i++) text += digits(tail[i],2);
    return grouped(text);
  }
  fail('ArgumentException');
}

export const Guid = {
  Empty:empty,
  AllBitsSet:'ffffffff-ffff-ffff-ffff-ffffffffffff',
  NewGuid:() => globalThis.crypto.randomUUID(),
  Parse:input => required(input),
  ParseExact:(input,spec) => required(input,spec),
  TryParse:(input,...args) => tryParse(input,undefined,args.at(-1)),
  TryParseExact:tryParse,
};
function writeBytes(value,destination,order,out) {
  if (!byteArray(destination)) fail('ArgumentException');
  if (out !== undefined) outArgument(out);
  const ok = destination.length >= 16;
  if (ok) {
    const data = bytes(value,order);
    for (let i=0;i<16;i++) destination[i] = data[i];
  }
  if (out !== undefined) out.set(ok ? 16 : 0);
  return ok;
}
function hashCode(value) {
  const b = bytes(value);
  let hash = 0;
  for (let i=0;i<16;i++) hash ^= b[i] << (8 * (i % 4));
  return hash;
}
export function guidMember(value,key) {
  const method = (result,fn) => ({result,get:() => fn});
  if (value === Guid && Object.hasOwn(Guid,key)) {
    if (typeof Guid[key] !== 'function') return {type:'Guid',get:()=>Guid[key]};
    return method(key.startsWith('Try') ? 'bool' : 'Guid',Guid[key]);
  }
  if (!isGuidString(value)) return;
  if (key === 'ToString') return method('string',spec => formatGuid(value,typeof spec === 'string' ? spec : null));
  if (key === 'ToByteArray') return method('byte[]',order => bytes(value,order));
  if (key === 'TryWriteBytes') return method('bool',(...args) => writeBytes(value,...args));
  if (key === 'GetHashCode') return method('int',() => hashCode(value));
  if (key === 'Version') return {type:'int',get:()=>Number.parseInt(value[14],16)};
  if (key === 'Variant') return {type:'int',get:()=>Number.parseInt(value[19],16)};
  if (key === 'Equals' || key === 'CompareTo') {
    const compare = (types,other) => {
      const comparable = isGuidString(other) && !['string','String','System.String'].includes(types[0]);
      if (key === 'Equals') return comparable && value === other;
      if (other == null) return 1;
      if (!comparable) fail('ArgumentException');
      return value < other ? -1 : value > other ? 1 : 0;
    };
    return method(key === 'Equals' ? 'bool' : 'int',withArgumentTypes(other => compare([],other),compare));
  }
}
