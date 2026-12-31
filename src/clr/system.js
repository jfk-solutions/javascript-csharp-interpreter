import { DateOnly, TimeOnly, newDateOnly, newTimeOnly, isTimeOnly } from './system/calendar.js';
import { DateTime, DateTimeKind, DateTimeOffset, TimeZoneInfo, TimeSpan,
  dateMember, newDate, temporalBinary, formatDate, isTimeSpan } from './system/dates.js';
import { numbers, numericConstant, numericResult, math, BitConverter, conversions,
  decimalConstructor, MidpointRounding } from './system/numbers.js';
import { Thrown, exceptionNames, isException, makeException } from '../runtime/errors.js';
import { isReference } from '../runtime/references.js';
import { withArgumentTypes } from '../runtime/host.js';
import { decimal, decimalKey, decimalOp, decimalParts, isDecimal } from '../decimal.js';
import { format, composite, typedComposite, strings, StringComparison, StringSplitOptions,
  MemoryExtensions, stringMember, newString, StringComparer } from './system/strings.js';
import { random } from './system/random.js';
import { captureEnvironment, environmentMembers, PlatformID, EnvironmentVariableTarget } from './system/environment.js';
import {simple} from '../runtime/types.js';

export { format, composite };

const emptyObject = () => Object.create(null);
const classes = { Random: random, DateTime: newDate, TimeSpan: TimeSpan.FromTicks,
  DateOnly:newDateOnly, TimeOnly:newTimeOnly,
  Decimal:decimalConstructor, decimal:decimalConstructor,
  object: emptyObject, Object: emptyObject };
const messages = {
  ArgumentException:'Value does not fall within the expected range.',
  ArgumentNullException:'Value cannot be null.',
  ArgumentOutOfRangeException:'Specified argument was out of the range of valid values.',
  InvalidProgramException:'Common Language Runtime detected an invalid program.',
  PlatformNotSupportedException:'Operation is not supported on this platform.',
  MissingMethodException:'Attempted to access a missing method.',
  InvalidCastException:'Specified cast is not valid.'
};
for (const name of exceptionNames) {
  classes[name] = (message, inner = null, third = null) => {
    let parameter;
    if (name === 'MissingMethodException' && typeof inner === 'string') {
      message = "Method '" + format(message) + '.' + inner + "' not found.";
      inner = null;
    } else if (name === 'ArgumentException' && typeof inner === 'string') {
      parameter = inner;
      inner = third;
    } else if ((name === 'ArgumentNullException' || name === 'ArgumentOutOfRangeException') && !isException(inner)) {
      parameter = message ?? null;
      message = third ?? inner;
      inner = null;
    }
    let text = format(message ?? messages[name] ?? "Exception of type 'System." + name + "' was thrown.");
    if (parameter) text = format(text + " (Parameter '" + format(parameter) + "')");
    return makeException(name,text,inner,parameter);
  };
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

function decimalHash(value) {
  // Equal values with different scales share a hash. Fold the three 32-bit
  // coefficient words and the flags of the normalized decimal.
  const {coefficient,scale} = decimalParts(decimal(decimalKey(value)));
  if (!coefficient) return 0;
  const magnitude = coefficient < 0n ? -coefficient : coefficient;
  const flags = (scale << 16) | (coefficient < 0n ? 0x80000000 : 0);
  return flags ^ Number(BigInt.asIntN(32,magnitude ^ (magnitude >> 32n) ^ (magnitude >> 64n)));
}

function decimalMember(value,key) {
  const method = (result,fn) => ({result,get:() => fn});
  if (key === 'ToString') return method('string',spec => format(value,spec));
  if (key === 'GetHashCode') return method('int',() => decimalHash(value));
  if (key === 'GetTypeCode') return method('TypeCode',() => 15);
  if (key !== 'CompareTo' && key !== 'Equals') return;
  const compare = (types,other) => {
    const integral = (typeof other === 'bigint' || Number.isSafeInteger(other)) &&
      !['object','Object','System.Object','float','double','Single','Double'].includes(types[0]);
    const comparable = isDecimal(other) || integral;
    if (key === 'Equals') return comparable && decimalOp('==',value,other);
    if (other == null) return 1;
    if (!comparable)
      throw new Thrown({Name:'ArgumentException', Message:'Expected a Decimal value'});
    return decimalOp('==',value,other) ? 0 : decimalOp('<',value,other) ? -1 : 1;
  };
  return method(key === 'Equals' ? 'bool' : 'int',withArgumentTypes(other => compare([],other),compare));
}

function member(value, key, tick, receiverType, newLine) {
  if (typeof key !== 'string') return;
  if (isDecimal(value)) return decimalMember(value,key);
  if (value === MidpointRounding && Object.hasOwn(value,key))
    return {type:'MidpointRounding', get:() => value[key]};
  if (value === StringComparison && Object.hasOwn(value,key))
    return {type:'StringComparison', get:() => value[key]};
  if (value === StringSplitOptions && Object.hasOwn(value,key))
    return {type:'StringSplitOptions', get:() => value[key]};
  const numeric = numericResult(value,key);
  if (key === 'Ticks' && (value instanceof Date || isTimeSpan(value) || isTimeOnly(value)))
    return {type:'long',get:()=>value instanceof Date ? dateMember(value,key) : value.Ticks};
  if (numeric && Object.hasOwn(value,key) && typeof value[key] === 'function')
    return {get:() => value[key],result:numeric};
  if (!['boolean','number','bigint','string'].includes(typeof value) && !(value instanceof Date)) return;
  let result;
  if (key === 'ToString') result = (spec, provider) => {
    if (value instanceof Date && provider) return formatDate(value, spec, provider);
    if (typeof value === 'string' && (spec === 'N' || spec === 'n') && guidPattern.test(value))
      return value.replaceAll('-', '');
    return format(value, spec, receiverType);
  };
  else if (typeof value === 'string') result = stringMember(value, key, tick, newLine);
  else if (key === 'Equals') result = other => value === other || temporalBinary('==', value, other) === true;
  else if (value instanceof Date) result = dateMember(value, key);
  if (result !== undefined) return { get: () => result };
}

const types = {
  ...numbers, DateOnly, TimeOnly, MidpointRounding, StringComparison, StringSplitOptions, MemoryExtensions, StringComparer,
  Math: math, MathF: math, BitConverter, DateTime, DateTimeKind, TimeSpan, DateTimeOffset, TimeZoneInfo, Guid,
  DayOfWeek: { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 },
  Random: { Shared: Object.freeze(random()) },
};
for (const type of Object.values(types)) Object.freeze(type);

export function system({ write, writeError, tick = () => {}, valueEquals = (a,b)=>a===b, copyValue = v=>v,
  environment = captureEnvironment() } = {}) {
  const Environment = environmentMembers(environment);
  function output(sink, suffix) {
    function writeTyped(types, value, ...args) {
      const text = args.length ? typedComposite(types, value, ...args) : format(value);
      sink(text + suffix);
    }
    return withArgumentTypes((...args) => writeTyped([], ...args), writeTyped);
  }
  const writer = sink => Object.freeze({
    Write: output(sink, ''),
    WriteLine: output(sink, Environment.NewLine),
  });
  const Out = writer(write ?? (text => console.log(text.replace(/\r?\n$/, ''))));
  const errorWriter = writer(writeError ?? write ?? (text => console.error(text.replace(/\r?\n$/, ''))));
  const Console = Object.freeze({ ...Out, Out, Error:errorWriter });
  // Script destructors have no automatic finalization queue. Suppression
  // validates the argument without forcing collection or invoking user code.
  const GC = Object.freeze({
    SuppressFinalize(value) {
      if (value==null)
        throw new Thrown(makeException('ArgumentNullException','Missing object',null,'obj'));
    }
  });
  const string = strings(tick);
  function referenceEquals(a,b) {
    return a===b && (a==null || ['object','string','function'].includes(typeof a));
  }
  const object = Object.freeze({
    Equals:withArgumentTypes(valueEquals,([left,right],a,b)=>{
      if (left && right && ['number','bigint','string'].includes(typeof a) && typeof a===typeof b &&
          ![left,right].some(t=>['object','dynamic','var'].includes(simple(t))) && simple(left)!==simple(right))
        return false;
      return valueEquals(a,b);
    }),
    ReferenceEquals:withArgumentTypes(referenceEquals,([left,right],a,b)=>
      referenceEquals(copyValue(a,left),copyValue(b,right))),
  });
  const makeString = (...args) => newString(tick, ...args);
  return {
    globals: { ...types, Convert: conversions(tick), Console, String: string, string, Object:object, object,
      PlatformID, Environment, EnvironmentVariableTarget, GC },
    classes: { ...classes, String: makeString, string: makeString },
    member(value, key, context) {
      if (value === Environment && ['TickCount64','TickCount','ProcessorCount'].includes(key))
        return {type:key === 'TickCount64' ? 'long' : 'int', get:()=>Environment[key]};
      return numericConstant(value,key) ?? member(value, key, tick, context?.receiverType, Environment.NewLine);
    },
  };
}
