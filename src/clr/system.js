import { DateTime, DateTimeKind, TimeSpan, dateMember, newDate } from './system/dates.js';
import { numbers, math, BitConverter, Convert } from './system/numbers.js';
import { format, composite, strings, StringComparison, stringMember, newString } from './system/strings.js';

export { format, composite };

function random(seed) {
  if (seed !== undefined && !Number.isInteger(seed)) throw new TypeError('Expected an integer seed');
  let state = seed >>> 0;
  // Seeded samples are reproducible, without relying on a particular .NET version.
  function sample() {
    if (seed === undefined) return Math.random();
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  return {
    NextDouble: sample,
    NextSingle: () => Math.floor(sample() * 16777216) / 16777216,
    Next(min = 2147483647, max) {
      if (max === undefined) [min, max] = [0, min];
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) throw new RangeError('Invalid random range');
      return min + Math.floor(sample() * (max - min));
    },
  };
}

const emptyObject = () => Object.create(null);
const classes = { Random: random, DateTime: newDate,
  object: emptyObject, Object: emptyObject };
for (const name of ['Exception', 'ArgumentException', 'ArgumentNullException', 'ArgumentOutOfRangeException',
  'FormatException', 'InvalidOperationException', 'NotImplementedException', 'NotSupportedException',
  'IndexOutOfRangeException', 'DivideByZeroException', 'OverflowException', 'NullReferenceException', 'TimeoutException']) {
  classes[name] = (message = name, inner = null) => ({
    Name: name, Message: format(message), InnerException: inner,
  });
}

function member(value, key, tick) {
  if (typeof key !== 'string') return;
  if (!['boolean','number','string'].includes(typeof value) && !(value instanceof Date)) return;
  let result;
  if (key === 'ToString') result = spec => format(value, spec);
  else if (typeof value === 'string') result = stringMember(value, key, tick);
  else if (key === 'Equals') result = other => value === other || (value instanceof Date &&
    other instanceof Date && Date.prototype.getTime.call(value) === Date.prototype.getTime.call(other));
  else if (value instanceof Date) result = dateMember(value, key);
  if (result !== undefined) return { get: () => result };
}

const types = {
  ...numbers, StringComparison,
  Math: math, MathF: math, Convert, BitConverter, DateTime, DateTimeKind, TimeSpan,
  Guid: { NewGuid: () => globalThis.crypto.randomUUID(), Empty: '00000000-0000-0000-0000-000000000000' },
};
for (const type of Object.values(types)) Object.freeze(type);

export function system({ write = text => console.log(text.replace(/\n$/, '')), tick = () => {} } = {}) {
  function output(suffix, value, ...args) {
    const text = args.length ? composite(value, ...args) : format(value);
    write(text + suffix);
  }
  const Console = Object.freeze({
    Write: (...args) => output('', ...args),
    WriteLine: (...args) => output('\n', ...args),
  });
  const string = strings(tick);
  const makeString = (...args) => newString(tick, ...args);
  return {
    globals: { ...types, Console, String: string, string },
    classes: { ...classes, String: makeString, string: makeString },
    member: (value, key) => member(value, key, tick),
  };
}
