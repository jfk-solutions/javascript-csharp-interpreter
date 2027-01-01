import { Thrown } from './errors.js';
import {isDecimal,decimalOp} from '../decimal.js';
import { temporalBinary } from '../clr/system/dates.js';
import { calendarBinary } from '../clr/system/calendar.js';
import { versionBinary } from '../clr/version.js';

export function scalar(value) {
  if (value !== null && !['number','bigint','string','boolean'].includes(typeof value))
    throw new TypeError('Expected a scalar operand');
  return value;
}

export function bounded(text) {
  if (text.length > 1048576) throw new RangeError('String limit');
  return text;
}

const invocations = new WeakMap();
export const getInvocationList = fn => invocations.get(fn) ?? [fn];
function delegate(op, a, b) {
  if (b == null) return a;
  if (a == null) return op === '+' ? b : null;
  const list = [...(invocations.get(a) ?? [a])];
  const other = invocations.get(b) ?? [b];
  if (op === '+') {
    if (list.length + other.length > 10000) throw new RangeError('Delegate limit');
    list.push(...other);
  } else {
    // Remove only the last matching invocation sequence.
    for (let i = list.length - other.length; i >= 0; i--) {
      if (other.every((fn,j) => fn === list[i+j])) {
        list.splice(i,other.length);
        break;
      }
    }
  }
  return multicast(list);
}

export function multicast(list,active) {
  if (list.length <= 1) return list[0] ?? null;
  const callback = (...args) => {
    let result;
    for (let i=0;i<list.length;i++) {
      if (active && !active(i)) continue;
      const fn = list[i];
      result = fn(...args);
    }
    return result;
  };
  invocations.set(callback,list);
  return callback;
}

export function binary(op,a,b,format,integral = false) {
  if ((isDecimal(a) || isDecimal(b)) && a != null && b != null &&
      typeof a !== 'string' && typeof b !== 'string') return decimalOp(op,a,b);
  const time = temporalBinary(op,a,b);
  if (time !== undefined) return time;
  const calendar = calendarBinary(op,a,b);
  if (calendar !== undefined) return calendar;
  const version = versionBinary(op,a,b);
  if (version !== undefined) return version;
  if (op === '==' || op === '!=') {
    const equal = typeof a === 'bigint' && typeof b === 'number' ? Number.isInteger(b) && a === BigInt(b)
      : typeof b === 'bigint' && typeof a === 'number' ? Number.isInteger(a) && b === BigInt(a)
      : a === b;
    return op === '==' ? equal : !equal;
  }
  if (op === '+' && (typeof a === 'string' || typeof b === 'string'))
    return bounded(format(a) + format(b));
  if ((op === '+' || op === '-') && (typeof a === 'function' || typeof b === 'function') &&
      (a == null || typeof a === 'function') && (b == null || typeof b === 'function'))
    return delegate(op,a,b);
  scalar(a);
  scalar(b);
  if (integral && b === 0 && (op === '/' || op === '%'))
    throw new Thrown({Message:'Attempted to divide by zero.',Name:'DivideByZeroException'});
  const bool = typeof a === 'boolean' && typeof b === 'boolean';
  switch (op) {
    case '+': return a+b;
    case '-': return a-b;
    case '*': return a*b;
    case '/': return integral ? Math.trunc(a/b) : a/b;
    case '%': return a%b;
    case '<': return a<b;
    case '>': return a>b;
    case '<=': return a<=b;
    case '>=': return a>=b;
    case '&': return bool ? a && b : a & b;
    case '|': return bool ? a || b : a | b;
    case '^': return bool ? a !== b : a ^ b;
    case '<<': return a << b;
    case '>>': return a >> b;
    case '>>>': return a >>> b;
    default: throw new Error('Unsupported operator ' + op);
  }
}
