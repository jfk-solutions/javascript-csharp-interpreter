import { DateTime, DateTimeKind, DateTimeOffset, TimeZoneInfo, TimeSpan,
  dateMember, newDate, temporalBinary, formatDate } from './system/dates.js';
import { numbers, math, BitConverter, conversions } from './system/numbers.js';
import { Thrown } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { format, composite, strings, StringComparison, StringSplitOptions,
  MemoryExtensions, stringMember, newString, StringComparer } from './system/strings.js';
import { random } from './system/random.js';
import { captureEnvironment, environmentMembers, PlatformID } from './system/environment.js';

export { format, composite };

const emptyObject = () => Object.create(null);
const classes = { Random: random, DateTime: newDate, TimeSpan: TimeSpan.FromTicks,
  object: emptyObject, Object: emptyObject };
for (const name of ['Exception', 'ArgumentException', 'ArgumentNullException', 'ArgumentOutOfRangeException',
  'FormatException', 'InvalidOperationException', 'NotImplementedException', 'NotSupportedException',
  'IndexOutOfRangeException', 'DivideByZeroException', 'OverflowException', 'NullReferenceException', 'TimeoutException']) {
  classes[name] = (message = name, inner = null) => ({
    Name: name, Message: format(message), InnerException: inner,
  });
}

const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseGuid(input) {
  if (typeof input !== 'string') return;
  const value = input.trim().toLowerCase().replace(/^\{(.+)\}$/, '$1')
    .replace(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/, '$1-$2-$3-$4-$5');
  if (guidPattern.test(value)) return value;
}
const Guid = {
  NewGuid: () => globalThis.crypto.randomUUID(),
  Empty: '00000000-0000-0000-0000-000000000000',
  Parse(input) {
    const value = parseGuid(input);
    if (!value) throw new Thrown({ Name: 'FormatException', Message: 'Invalid GUID' });
    return value;
  },
  TryParse(input, out) {
    if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
    const value = parseGuid(input);
    out.set(value ?? Guid.Empty);
    return value !== undefined;
  },
};

function member(value, key, tick) {
  if (typeof key !== 'string') return;
  if (!['boolean','number','string'].includes(typeof value) && !(value instanceof Date)) return;
  let result;
  if (key === 'ToString') result = (spec, provider) => {
    if (value instanceof Date && provider) return formatDate(value, spec, provider);
    if (typeof value === 'string' && (spec === 'N' || spec === 'n') && guidPattern.test(value))
      return value.replaceAll('-', '');
    return format(value, spec);
  };
  else if (typeof value === 'string') result = stringMember(value, key, tick);
  else if (key === 'Equals') result = other => value === other || temporalBinary('==', value, other) === true;
  else if (value instanceof Date) result = dateMember(value, key);
  if (result !== undefined) return { get: () => result };
}

const types = {
  ...numbers, StringComparison, StringSplitOptions, MemoryExtensions, StringComparer,
  Math: math, MathF: math, BitConverter, DateTime, DateTimeKind, TimeSpan, DateTimeOffset, TimeZoneInfo, Guid,
  DayOfWeek: { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 },
  Random: { Shared: Object.freeze(random()) },
};
for (const type of Object.values(types)) Object.freeze(type);

export function system({ write = text => console.log(text.replace(/\r?\n$/, '')), tick = () => {},
  environment = captureEnvironment() } = {}) {
  const Environment = environmentMembers(environment);
  function output(suffix, value, ...args) {
    const text = args.length ? composite(value, ...args) : format(value);
    write(text + suffix);
  }
  const Console = Object.freeze({
    Write: (...args) => output('', ...args),
    WriteLine: (...args) => output(Environment.NewLine, ...args),
  });
  const string = strings(tick);
  const makeString = (...args) => newString(tick, ...args);
  return {
    globals: { ...types, Convert: conversions(tick), Console, String: string, string, PlatformID, Environment },
    classes: { ...classes, String: makeString, string: makeString },
    member: (value, key) => member(value, key, tick),
  };
}
