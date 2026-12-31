import { composite, format } from './system/strings.js';
import { integer, isArray, itemAt } from './sequence.js';

const limit = 1048576;

function StringBuilder(initial = '', capacity = 0, newLine = '\n') {
  integer(capacity, limit);
  let text = typeof initial === 'number' ? '' : format(initial);
  if (typeof initial === 'number') integer(initial, limit);

  function append(value) {
    integer(text.length + value.length, limit);
    text += value;
    return result;
  }

  const result = {
    get Length() { return text.length; },
    set Length(length) {
      integer(length, limit);
      text = text.slice(0, length).padEnd(length, '\0');
    },
    Append: value => append(format(value)),
    AppendLine: value => append(format(value) + newLine),
    AppendFormat: (...args) => append(composite(...args)),
    Remove(start, count) {
      integer(start, text.length);
      integer(count, text.length - start);
      text = text.slice(0, start) + text.slice(start + count);
      return result;
    },
    Insert(index, value, count = 1) {
      integer(index, text.length);
      integer(count, limit);
      const piece = format(value);
      integer(text.length + piece.length * count, limit);
      text = text.slice(0, index) + piece.repeat(count) + text.slice(index);
      return result;
    },
    Clear() {
      text = '';
      return result;
    },
    ToString(start = 0, count) {
      integer(start, text.length);
      count ??= text.length - start;
      integer(count, text.length - start);
      return text.slice(start, start + count);
    }
  };
  return result;
}

function encoding(name, tick) {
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
    const label = utf8 ? 'utf-8' : littleEndian ? 'utf-16le' : 'utf-16be';
    // Encoding.GetString preserves a leading U+FEFF, unlike a stream reader.
    return new TextDecoder(label, { ignoreBOM: true }).decode(data);
  }

  function encode(input, start = 0, count) {
    if (typeof input !== 'string') throw new TypeError('Expected string');
    integer(start, input.length);
    count ??= input.length - start;
    integer(count, Math.min(input.length - start, limit));
    const text = input.slice(start, start + count);
    if (utf8) {
      const bytes = new TextEncoder().encode(text);
      integer(bytes.length, limit);
      return bytes;
    }
    if (singleByte) {
      const bytes = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        const code = text.charCodeAt(i);
        bytes[i] = code <= maxByte ? code : 63;
      }
      return bytes;
    }
    const bytes = new Uint8Array(integer(count * 2, limit));
    const view = new DataView(bytes.buffer);
    const valid = text.toWellFormed();
    for (let i = 0; i < count; i++) view.setUint16(i * 2, valid.charCodeAt(i), littleEndian);
    return bytes;
  }

  return Object.freeze({
    GetString: getString,
    GetChars: (...args) => getString(...args).split(''),
    GetCharCount: (...args) => getString(...args).length,
    GetBytes: (...args) => Array.from(encode(...args), byte => { tick(); return byte; }),
    GetByteCount: (...args) => encode(...args).length,
  });
}

export function text({ tick = () => {}, environment } = {}) {
  const Encoding = Object.freeze(Object.fromEntries(
    ['ASCII', 'UTF8', 'Unicode', 'BigEndianUnicode', 'Latin1'].map(name => [name, encoding(name, tick)])
  ));
  return { globals: { Encoding }, classes: {
    StringBuilder: (initial,capacity)=>StringBuilder(initial,capacity,environment?.newLine)
  } };
}
