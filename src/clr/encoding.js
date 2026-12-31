import { integer, isArray } from './sequence.js';
import { spanAccess } from '../runtime/spans.js';
import { isReference } from '../runtime/references.js';
import { withArgumentTypes } from '../runtime/host.js';
import { Thrown } from '../runtime/errors.js';
import { writeBuffer } from './system/byte-codec.js';

const limit = 1048576;
const arrayType = Symbol.for('csharp.arrayType');
const instances = new WeakMap();
const typed = fn => withArgumentTypes((...args) => fn([],...args),fn);
function inputBuffer(value,byte) {
  const span = spanAccess(value);
  if (span) {
    const expected = byte ? /<(?:byte|(?:System\.)?Byte)>$/ : /<(?:char|(?:System\.)?Char)>$/;
    if (!expected.test(span.type)) throw new TypeError('Unexpected span type');
    return {length:span.length,get:i=>span.at(i).get()};
  }
  if (!isArray(value)) throw new TypeError('Expected array or span');
  return {length:value.length,get(i) {
    const item = Object.getOwnPropertyDescriptor(value,i);
    if (!item) throw new RangeError('Missing array element');
    if (!Object.hasOwn(item,'value')) throw new TypeError('Expected data element');
    return item.value;
  }};
}
const names = {
  ASCII:'US-ASCII', UTF8:'Unicode (UTF-8)', Unicode:'Unicode',
  BigEndianUnicode:'Unicode (Big-Endian)', Latin1:'Western European (ISO)'
};
const definitions = [
  ['ASCII', 20127, 'us-ascii', [], 'ascii', 'us', 'ansi_x3.4-1968'],
  ['UTF8', 65001, 'utf-8', [239, 187, 191], 'unicode-1-1-utf-8'],
  ['Unicode', 1200, 'utf-16', [255, 254], 'utf-16le', 'unicode', 'ucs-2'],
  ['BigEndianUnicode', 1201, 'utf-16BE', [254, 255], 'unicodeFFFE'],
  ['Latin1', 28591, 'iso-8859-1', [], 'latin1', 'iso8859-1', 'iso_8859-1', 'cp819', 'iso-ir-100']
];

function encoding(definition, tick, emitBom = true, strict = false) {
  const [name, CodePage, WebName, preamble] = definition;
  const singleByte = name === 'ASCII' || name === 'Latin1';
  const maxByte = name === 'ASCII' ? 127 : 255;
  const utf8 = name === 'UTF8';
  const littleEndian = name === 'Unicode';

  function getString(bytes, start = 0, count) {
    bytes = inputBuffer(bytes,true);
    integer(start, bytes.length);
    count ??= bytes.length - start;
    integer(count, Math.min(bytes.length - start, limit));
    const data = singleByte ? null : new Uint8Array(count);
    let result = '';
    for (let i = 0; i < count; i++) {
      tick();
      const byte = integer(bytes.get(start+i),255);
      // TextDecoder maps the label "latin1" to Windows-1252 in browsers.
      if (singleByte) result += String.fromCharCode(byte <= maxByte ? byte : 63);
      else data[i] = byte;
    }
    if (singleByte) return result;
    // Encoding.GetString preserves a leading U+FEFF, unlike a stream reader.
    try { return new TextDecoder(WebName, {ignoreBOM:true, fatal:strict}).decode(data); }
    catch (error) {
      if (!strict || !(error instanceof TypeError)) throw error;
      throw new Thrown({Name:'DecoderFallbackException',Message:'Invalid encoded byte sequence.'});
    }
  }

  function encode(input, start = 0, count, countOnly = false) {
    if (typeof input !== 'string') input = inputBuffer(input,false);
    integer(start, input.length);
    count ??= input.length - start;
    integer(count, Math.min(input.length - start, limit));
    let text = '';
    if (typeof input === 'string') {
      for (let i = 0; i < count; i++) tick();
      text = input.slice(start, start + count);
    } else for (let i = 0; i < count; i++) {
      tick();
      const char = input.get(start+i);
      if (typeof char !== 'string' || char.length !== 1) throw new TypeError('Expected character');
      text += char;
    }
    if (strict && !text.isWellFormed())
      throw new Thrown({Name:'EncoderFallbackException',Message:'Invalid UTF-16 sequence.'});
    if (utf8) {
      const bytes = new TextEncoder().encode(text);
      integer(bytes.length, limit);
      return countOnly ? bytes.length : bytes;
    }
    const length = integer(count * (singleByte ? 1 : 2), limit);
    if (countOnly) return length;
    const bytes = new Uint8Array(length);
    if (singleByte) {
      for (let i = 0; i < count; i++) {
        const code = text.charCodeAt(i);
        bytes[i] = code <= maxByte ? code : 63;
      }
      return bytes;
    }
    const view = new DataView(bytes.buffer);
    const valid = text.toWellFormed();
    for (let i = 0; i < count; i++) view.setUint16(i * 2, valid.charCodeAt(i), littleEndian);
    return bytes;
  }

  function output(data,type) {
    const result = new Array(data.length);
    Object.defineProperty(result,arrayType,{value:type});
    for (let i = 0; i < data.length; i++) {
      tick();
      result[i] = data[i];
    }
    return result;
  }

  function transform(codec,type,tryWrite = false) {
    return typed((types,input,...args) => {
      const span = tryWrite || args.length === 1 && typeof args[0] !== 'number';
      const [start,count,dest,offset = 0] = span ? [0,undefined,args[0]] : args;
      const out = tryWrite && args[1];
      if (tryWrite && (!isReference(out) || out.modifier !== 'out'))
        throw new TypeError('Expected out count');
      const data = codec(input,start,count);
      if (!span && dest === undefined) return output(data,type+'[]');
      const hint = types[span ? 1 : 3];
      if (spanAccess(dest,hint)?.type.startsWith('ReadOnlySpan'))
        throw new TypeError('Expected writable span');
      const success = writeBuffer(tick,dest,type,hint,data,offset);
      if (tryWrite) {
        out.set(success ? data.length : 0);
        return success;
      }
      if (!success) throw new RangeError('Destination too small');
      return data.length;
    });
  }
  const max = count => integer(count,2147483647);
  const result = Object.freeze({
    CodePage, WebName, IsSingleByte: singleByte, EncodingName:names[name],
    GetPreamble: () => output(emitBom ? preamble : [], 'byte[]'),
    GetString: getString,
    GetChars: transform(getString,'char'),
    TryGetChars: transform(getString,'char',true),
    GetCharCount: (...args) => getString(...args).length,
    GetBytes: transform(encode,'byte'),
    TryGetBytes: transform(encode,'byte',true),
    GetByteCount: (text, start, count) => encode(text, start, count, true),
    GetMaxByteCount: count => max((max(count)+1)*(singleByte ? 1 : utf8 ? 3 : 2)),
    GetMaxCharCount: count => singleByte ? max(count) : utf8 ? max(max(count)+1) : Math.ceil(max(count)/2)+1,
  });
  instances.set(result,{definition,tick,emitBom,strict});
  return result;
}

export function encodingClasses(tick = () => {}) {
  return {
    ASCIIEncoding: () => encoding(definitions[0],tick),
    UTF8Encoding: (emitBom = false,strict = false) => encoding(definitions[1],tick,emitBom,strict),
    UnicodeEncoding: (bigEndian = false,emitBom = true,strict = false) =>
      encoding(definitions[bigEndian ? 3 : 2],tick,emitBom,strict),
  };
}

// A stream or converter must always charge its own interpreter's budget,
// even if a trusted host passes an encoding created by another interpreter.
export function localEncoding(value,tick) {
  const info = instances.get(value);
  if (!info) throw new TypeError('Expected encoding');
  return info.tick === tick ? value : encoding(info.definition,tick,info.emitBom,info.strict);
}

export function encodings(tick = () => {}) {
  const lookup = new Map(), result = {};
  for (const definition of definitions) {
    const [name, codePage, webName, , ...aliases] = definition;
    const value = result[name] = encoding(definition, tick);
    lookup.set(codePage, value);
    for (const alias of [webName, ...aliases]) lookup.set(alias.toLowerCase(), value);
  }
  result.Default = encoding(definitions[1],tick,false);
  lookup.set(0,result.Default);
  result.Convert = (source,target,bytes,start,count) => {
    return localEncoding(target,tick).GetBytes(localEncoding(source,tick).GetString(bytes,start,count));
  };
  result.GetEncoding = key => {
    const value = lookup.get(typeof key === 'string' ? key.toLowerCase() : key);
    if (!value) throw new RangeError('Unsupported encoding');
    return value;
  };
  return Object.freeze(result);
}
