import { DateOnly, TimeOnly, newDateOnly, newTimeOnly, isTimeOnly, isDateOnly } from './system/calendar.js';
import { DateTime, DateTimeKind, DateTimeOffset, TimeZoneInfo, TimeSpan,
  dateMember, newDate, temporalBinary, formatDate, isTimeSpan, newTimeSpan } from './system/dates.js';
import { numbers, numericConstant, numericResult, floatingMember, math, bitConverter, conversions,
  decimalConstructor, MidpointRounding } from './system/numbers.js';
import { Thrown, exceptionNames, isException, makeException } from '../runtime/errors.js';
import { Guid, guidMember, guidType, newGuid } from './system/guid.js';
import { withArgumentTypes } from '../runtime/host.js';
import { decimal, decimalKey, decimalOp, decimalParts, isDecimal } from '../decimal.js';
import { format, composite, strings, StringComparison, StringSplitOptions,
  stringMember, newString, StringComparer } from './system/strings.js';
import {memoryExtensions} from './system/memory-extensions.js';
import { random } from './system/random.js';
import { captureEnvironment, environmentMembers, PlatformID, EnvironmentVariableTarget } from './system/environment.js';
import {simple} from '../runtime/types.js';
import {Index,Range,makeIndex,makeRange} from '../runtime/range.js';
import {consoleInput} from './console-input.js';
import {consoleOutput} from './console-output.js';

export { format, composite };

const emptyObject = () => Object.create(null);
const classes = { DateTime: newDate, TimeSpan: newTimeSpan, Index:makeIndex, Range:makeRange,
  Guid:newGuid, DateOnly:newDateOnly, TimeOnly:newTimeOnly,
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

function scalarMember(value,key,receiverType) {
  if (key === 'ToString') return (spec,provider) => {
    if (provider && value instanceof Date) return formatDate(value,spec,provider);
    return format(value,spec,receiverType);
  };
  if (key === 'Equals') return other => value === other || temporalBinary('==',value,other) === true;
}

function readMember(result) {
  if (result !== undefined) return {get:() => result};
}

function member(value, key, tick, receiverType, newLine) {
  if (typeof key !== 'string') return;
  // Primitive lookups don't need static numeric metadata or object brands.
  switch (typeof value) {
    case 'string':
      if (receiverType && guidType(receiverType)) return guidMember(value,key);
      if (key === 'AsSpan') return {result:'ReadOnlySpan<char>',get:()=>stringMember(value,key,tick,newLine)};
      return readMember(key === 'ToString' ? scalarMember(value,key,receiverType)
        : stringMember(value,key,tick,newLine));
    case 'number': case 'bigint': case 'boolean':
      if (typeof value==='number' && (key==='Equals' || key==='CompareTo')) {
        const type = simple(receiverType);
        if (type==='double' || type==='float') return floatingMember(value,key,type);
      }
      if ((key==='ToInt32' || key==='ToInt64') && ['nint','IntPtr'].includes(simple(receiverType))) {
        return {result:key==='ToInt32' ? 'int' : 'long',get:()=>()=>{
          if (key==='ToInt64') return value;
          if (value < -2147483648 || value > 2147483647)
            throw new Thrown(makeException('OverflowException','Value does not fit in Int32'));
          return Number(value);
        }};
      }
      if ((key === 'ToString' || key === 'Equals') && !guidType(receiverType))
        return readMember(scalarMember(value,key,receiverType));
      return;
    case 'object':
      if (!value || Array.isArray(value)) return;
      return numericConstant(value,key) ?? objectMember(value,key,receiverType);
    default: return;
  }
}

function objectMember(value,key,receiverType) {
  if (value === types.DayOfWeek && Object.hasOwn(value,key))
    return {type:'DayOfWeek',get:()=>value[key]};
  if (key === 'DayOfWeek' && (value instanceof Date || isDateOnly(value)))
    return {type:'DayOfWeek',get:()=>value instanceof Date ? dateMember(value,key) : value[key]};
  if (value === Guid || receiverType && guidType(receiverType)) return guidMember(value,key);
  if (isDecimal(value)) return decimalMember(value,key);
  if (value === MidpointRounding && Object.hasOwn(value,key))
    return {type:'MidpointRounding', get:() => value[key]};
  if (value === StringComparison && Object.hasOwn(value,key))
    return {type:'StringComparison', get:() => value[key]};
  if (value === StringSplitOptions && Object.hasOwn(value,key))
    return {type:'StringSplitOptions', get:() => value[key]};
  const numeric = numericResult(value,key);
  if (numeric && Object.hasOwn(value,key) && typeof value[key] === 'function')
    return {get:() => value[key],result:numeric};
  const date = value instanceof Date;
  if (key === 'Ticks' && (date || isTimeSpan(value) || isTimeOnly(value)))
    return {type:'long',get:()=>date ? dateMember(value,key) : value.Ticks};
  if (date) return readMember(scalarMember(value,key,receiverType) ?? dateMember(value,key));
}

const types = {
  ...numbers, DateOnly, TimeOnly, MidpointRounding, StringComparison, StringSplitOptions, StringComparer, Index, Range,
  Math: math, MathF: math, DateTime, DateTimeKind, TimeSpan, DateTimeOffset, TimeZoneInfo, Guid,
  DayOfWeek: { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 },
};
for (const type of Object.values(types)) Object.freeze(type);

export function system(runtime = {}) {
  const { tick = () => {}, valueEquals = (a,b)=>a===b, copyValue = v=>v,
    environment = captureEnvironment() } = runtime;
  const memory = memoryExtensions({...runtime,tick,valueEquals,copyValue});
  const Environment = environmentMembers(environment);
  const terminal = consoleInput(runtime,consoleOutput(runtime,Environment.NewLine),Environment.NewLine);
  const registerRandom = runtime.registerTypes?.('System',['Random']);
  function createRandom(seed) {
    const instance = random(seed,tick);
    runtime.tag?.(instance,'Random','System.Random');
    registerRandom?.(instance,'System.Random');
    return instance;
  }
  const Random = Object.freeze({Shared:createRandom()});
  // Script destructors have no automatic finalization queue. Suppression
  // validates the argument without forcing collection or invoking user code.
  const GC = Object.freeze({
    SuppressFinalize(value) {
      if (value==null)
        throw new Thrown(makeException('ArgumentNullException','Missing object',null,'obj'));
    }
  });
  const string = strings(tick);
  // These CLR parameters require a string even when the wrapper's preferred
  // scalar type is numeric. Consult only this session's explicit converters.
  function stringArgument(value) {
    if (value==null || typeof value!=='object' && typeof value!=='function') return value;
    const convert = runtime.isType?.hostConversions?.get(value);
    if (!convert) return value;
    const result = convert('string','implicit');
    if (result===undefined) return value;
    if (result!==null && typeof result!=='string') throw new TypeError('Expected a string host argument');
    return result;
  }
  const tryParseInt = (input,...args)=>numbers.int.TryParse(stringArgument(input),...args);
  const isNullOrEmpty = input=>string.IsNullOrEmpty(stringArgument(input));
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
    globals: { ...types, Convert: conversions(tick), BitConverter: bitConverter(tick), ...terminal.globals, String: string, string, Object:object, object,
      PlatformID, Environment, EnvironmentVariableTarget, GC, Random, MemoryExtensions:memory.methods },
    classes: { ...classes, Random:createRandom, String: makeString, string: makeString },
    defaults:{Index:()=>Index.Start,Range:()=>makeRange()},
    convert(value,type) {
      if (typeof value==='number' && (type==='Index' || type==='System.Index') && !runtime.lookupType?.(type))
        return makeIndex(value);
      return memory.convert(value,type);
    },
    member(value, key, context) {
      if (value===numbers.int && key==='TryParse') return {result:'bool',get:()=>tryParseInt};
      if (value===string && key==='IsNullOrEmpty') return {result:'bool',get:()=>isNullOrEmpty};
      if (value === Environment && ['TickCount64','TickCount','ProcessorCount'].includes(key))
        return {type:key === 'TickCount64' ? 'long' : 'int', get:()=>Environment[key]};
      return terminal.member(value,key) ?? memory.member(value,key,context) ?? member(value,key,tick,context?.receiverType,Environment.NewLine);
    },
  };
}
