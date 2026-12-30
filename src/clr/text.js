import { composite, format } from './system/strings.js';
import { integer, isArray, itemAt } from './sequence.js';

const limit = 1048576;

function StringBuilder(initial = '') {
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
    AppendLine: value => append(format(value) + '\n'),
    AppendFormat: (...args) => append(composite(...args)),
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

function encoding(ascii, tick) {
  return {
    GetString(bytes, start = 0, count) {
      if (!isArray(bytes)) throw new TypeError('Expected byte array');
      integer(start, bytes.length);
      count ??= bytes.length - start;
      integer(count, Math.min(bytes.length - start, limit));
      const data = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        tick();
        const byte = integer(itemAt(bytes, start + i), 255);
        data[i] = ascii && byte > 127 ? 63 : byte;
      }
      return new TextDecoder('utf-8', { ignoreBOM: true }).decode(data);
    },
    GetBytes(input) {
      if (typeof input !== 'string') throw new TypeError('Expected string');
      integer(input.length, limit);
      const data = new TextEncoder().encode(ascii ? input.replace(/[^\x00-\x7f]/g, '?') : input);
      return Array.from(data, byte => {
        tick();
        return byte;
      });
    }
  };
}

export function text({ tick }) {
  const Encoding = { ASCII: encoding(true, tick), UTF8: encoding(false, tick) };
  return { globals: { Encoding }, classes: { StringBuilder } };
}
