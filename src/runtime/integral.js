import {Thrown} from './errors.js';
import {simple,convert} from './types.js';
import {binary} from './operators.js';
import {fit64} from '../integer.js';

const bounds = new Map([
  ['sbyte',[-128,127]], ['byte',[0,255]], ['short',[-32768,32767]], ['ushort',[0,65535]],
  ['int',[-2147483648,2147483647]], ['uint',[0,4294967295]], ['char',[0,65535]]
]);

const signed = new Set(['int','sbyte','short']);
// For uint + int a nonnegative int constant may convert to uint. A signed
// variable instead promotes the pair to long, regardless of its current value.
export function promotion(op,left,right,a,b) {
  const l = simple(left), r = simple(right);
  if (['<<','>>','>>>'].includes(op))
    return ['uint','long','ulong'].includes(l) ? l : 'int';
  if (l === 'ulong' || r === 'ulong') return 'ulong';
  if (l === 'long' || r === 'long') return 'long';
  if (l !== 'uint' && r !== 'uint') return 'int';
  const other = l === 'uint' ? r : l;
  const expr = l === 'uint' ? b : a;
  if (other === 'int' && expr?.kind === 'literal' && expr.constant !== false && expr.value >= 0) return 'uint';
  return signed.has(other) ? 'long' : 'uint';
}

function overflow() {
  throw new Thrown({Name:'OverflowException',Message:'Arithmetic operation resulted in an overflow.'});
}

export function checked(value,type,locals) {
  if (locals.checked && (typeof value === 'number' || typeof value === 'bigint')) {
    const alias = simple(type);
    if (alias === 'long' || alias === 'ulong') return fit64(value,alias,true);
    const range = bounds.get(alias);
    const n = typeof value === 'bigint' ? value : Math.trunc(value);
    if (range && !(n >= range[0] && n <= range[1])) overflow();
  }
  return value;
}

// Normalize before returning the expression result, including when no typed
// storage follows it (boxing, interpolation and the next arithmetic operation).
export function narrow(value,type,locals) {
  if (typeof value !== 'number' && typeof value !== 'bigint') return value;
  if (typeof value==='number') {
    if (type==='int') return checked(value,type,locals) | 0;
    if (type==='uint') return checked(value,type,locals) >>> 0;
  }
  const alias = simple(type);
  if (alias === 'long' || alias === 'ulong') return fit64(value,alias,locals.checked);
  if (!bounds.has(alias)) return value;
  return convert(checked(value,type,locals),type);
}

function wide(op,a,b,type,locals) {
  const left = BigInt(a), right = BigInt(b);
  const shift = right & 63n;
  let value;
  switch (op) {
    case '+': value = left + right; break;
    case '-': value = left - right; break;
    case '*': value = left * right; break;
    case '/': case '%':
      if (!right) throw new Thrown({Name:'DivideByZeroException',Message:'Attempted to divide by zero.'});
      if (left === -9223372036854775808n && right === -1n) overflow();
      value = op === '/' ? left / right : left % right;
      break;
    case '&': return fit64(left & right,type);
    case '|': return fit64(left | right,type);
    case '^': return fit64(left ^ right,type);
    case '<<': return fit64(left << shift,type);
    case '>>': return fit64(left >> shift,type);
    case '>>>': return fit64(BigInt.asUintN(64,left) >> shift,type);
    default: throw new Error('Unsupported integer operator ' + op);
  }
  return fit64(value,type,locals.checked);
}

export const arithmetic = new Set(['+','-','*','/','%','<<','>>','>>>','^','|','&']);
export function arithmeticResult(op,a,b,format,type,locals) {
  const big = typeof a === 'bigint' || typeof b === 'bigint';
  if ((big || type === 'long' || type === 'ulong') && arithmetic.has(op) &&
      (typeof a === 'bigint' || typeof a === 'number') && (typeof b === 'bigint' || typeof b === 'number')) {
    if (type === 'long' || type === 'ulong') return wide(op,a,b,type,locals);
    if (big) return binary(op,Number(a),Number(b),format,false);
  }
  // Both operands have already passed overload resolution. Plain numbers
  // need no temporal, delegate, string or decimal dispatch.
  if (typeof a === 'number' && typeof b === 'number') {
    switch (op) {
      case '<': return a<b;
      case '>': return a>b;
      case '<=': return a<=b;
      case '>=': return a>=b;
      case '==': return a===b;
      case '!=': return a!==b;
      case '+': return narrow(a+b,type,locals);
      case '-': return narrow(a-b,type,locals);
    }
    if (type === 'double') return binary(op,a,b,format,false);
    if (type !== 'int' && type !== 'uint') return narrow(binary(op,a,b,format,!!type),type,locals);
    const unsigned = type === 'uint';
    // Both integer division and remainder overflow here, even in unchecked code.
    if (!unsigned && (op === '/' || op === '%') && a === -2147483648 && b === -1) overflow();
    if (op === '*' && !locals.checked) {
      const product = Math.imul(a,b);
      return unsigned ? product >>> 0 : product;
    }
    if (op === '>>' && unsigned) return a >>> b;
    if (['&','|','^','<<','>>','>>>'].includes(op)) {
      const bits = binary(op,a,b,format,true);
      return unsigned ? bits >>> 0 : bits | 0;
    }
  }
  return narrow(binary(op,a,b,format,!!type),type,locals);
}
