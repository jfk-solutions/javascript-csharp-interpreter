import { integer, isArray, itemAt } from './sequence.js';

const limit = 1048576;
const arrayType = Symbol.for('csharp.arrayType');
const definitions = [
  ['ASCII', 20127, 'us-ascii', [], 'ascii', 'us', 'ansi_x3.4-1968'],
  ['UTF8', 65001, 'utf-8', [239, 187, 191], 'unicode-1-1-utf-8'],
  ['Unicode', 1200, 'utf-16', [255, 254], 'utf-16le', 'unicode', 'ucs-2'],
  ['BigEndianUnicode', 1201, 'utf-16BE', [254, 255], 'unicodeFFFE'],
  ['Latin1', 28591, 'iso-8859-1', [], 'latin1', 'iso8859-1', 'iso_8859-1', 'cp819', 'iso-ir-100']
];

function encoding([name, CodePage, WebName, preamble], tick) {
  const singleByte = name === 'ASCII' || name === 'Latin1';
  const maxByte = name === 'ASCII' ? 127 : 255;
  const utf8 = name === 'UTF8';
  const littleEndian = name === 'Unicode';

  function getString(bytes, start = 0, count) {
    if (!isArray(bytes)) throw new TypeError('Expected byte array');
    integer(start, bytes.length);
    count ??= bytes.length - start;
    integer(count, Math.min(bytes.length - start, limit));
    const data = singleByte ? null : new Uint8Array(count);
    let result = '';
    for (let i = 0; i < count; i++) {
      tick();
      const byte = integer(itemAt(bytes, start + i), 255);
      // TextDecoder maps the label "latin1" to Windows-1252 in browsers.
      if (singleByte) result += String.fromCharCode(byte <= maxByte ? byte : 63);
      else data[i] = byte;
    }
    if (singleByte) return result;
    // Encoding.GetString preserves a leading U+FEFF, unlike a stream reader.
    return new TextDecoder(WebName, { ignoreBOM: true }).decode(data);
  }

  function encode(input, start = 0, count, countOnly = false) {
    if (typeof input !== 'string' && !Array.isArray(input)) throw new TypeError('Expected string or char array');
    integer(start, input.length);
    count ??= input.length - start;
    integer(count, Math.min(input.length - start, limit));
    let text = '';
    if (typeof input === 'string') {
      for (let i = 0; i < count; i++) tick();
      text = input.slice(start, start + count);
    } else for (let i = 0; i < count; i++) {
      tick();
      const char = itemAt(input, start + i);
      if (typeof char !== 'string' || char.length !== 1) throw new TypeError('Expected character');
      text += char;
    }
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

  // The five-argument overload writes into a caller-owned buffer. Validate
  // its capacity before writing the first element, even for an empty slice.
  function output(data, type, destination, offset = 0) {
    let result = destination;
    if (destination === undefined) {
      result = new Array(data.length);
      Object.defineProperty(result, arrayType, {value: type});
    } else {
      if (!Array.isArray(result) && !(type === 'byte[]' && result instanceof Uint8Array))
        throw new TypeError('Expected destination array');
      integer(offset, result.length);
      integer(data.length, result.length - offset);
    }
    for (let i = 0; i < data.length; i++) {
      tick();
      result[offset + i] = data[i];
    }
    return destination === undefined ? result : data.length;
  }

  return Object.freeze({
    CodePage, WebName, IsSingleByte: singleByte,
    GetPreamble: () => output(preamble, 'byte[]'),
    GetString: getString,
    GetChars: (bytes, start, count, destination, offset) =>
      output(getString(bytes, start, count), 'char[]', destination, offset),
    GetCharCount: (...args) => getString(...args).length,
    GetBytes: (text, start, count, destination, offset) =>
      output(encode(text, start, count), 'byte[]', destination, offset),
    GetByteCount: (text, start, count) => encode(text, start, count, true),
  });
}

export function encodings(tick) {
  const lookup = new Map(), result = {};
  for (const definition of definitions) {
    const [name, codePage, webName, , ...aliases] = definition;
    const value = result[name] = encoding(definition, tick);
    lookup.set(codePage, value);
    for (const alias of [webName, ...aliases]) lookup.set(alias.toLowerCase(), value);
  }
  result.GetEncoding = key => {
    const value = lookup.get(typeof key === 'string' ? key.toLowerCase() : key);
    if (!value) throw new RangeError('Unsupported encoding');
    return value;
  };
  return Object.freeze(result);
}
