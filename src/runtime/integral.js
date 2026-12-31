import {Thrown} from './errors.js';
import {simple,convert} from './types.js';
import {binary} from './operators.js';

const bounds = new Map([
  ['sbyte',[-128,127]], ['byte',[0,255]], ['short',[-32768,32767]], ['ushort',[0,65535]],
  ['int',[-2147483648,2147483647]], ['uint',[0,4294967295]]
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
  if (other === 'int' && expr?.kind === 'literal' && expr.value >= 0) return 'uint';
  return signed.has(other) ? 'long' : 'uint';
}

function overflow() {
  throw new Thrown({Name:'OverflowException',Message:'Arithmetic operation resulted in an overflow.'});
}

export function checked(value,type,locals) {
  if (locals.checked && typeof value === 'number') {
    const range = bounds.get(simple(type));
    if (range && !(Math.trunc(value) >= range[0] && Math.trunc(value) <= range[1])) overflow();
  }
  return value;
}

// Normalize before returning the expression result, including when no typed
// storage follows it (boxing, interpolation and the next arithmetic operation).
export function narrow(value,type,locals) {
  if (typeof value !== 'number' || !bounds.has(simple(type))) return value;
  return convert(checked(value,type,locals),type);
}

export function arithmeticResult(op,a,b,format,type,locals) {
  if ((type === 'int' || type === 'uint') && typeof a === 'number' && typeof b === 'number') {
    const unsigned = type === 'uint';
    // Integer division of Int32.MinValue by -1 overflows even in unchecked code.
    if (!unsigned && op === '/' && a === -2147483648 && b === -1) overflow();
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
