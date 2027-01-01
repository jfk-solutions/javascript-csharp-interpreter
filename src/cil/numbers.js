import {arithmeticResult} from '../runtime/integral.js';
import {fit64} from '../integer.js';
import {mathOps,comparisons} from './instructions.js';

const checked = {checked:true}, unchecked = {checked:false};
const floating = {Add:(a,b)=>a+b,Sub:(a,b)=>a-b,Mul:(a,b)=>a*b,Div:(a,b)=>a/b,Rem:(a,b)=>a%b};

// CIL stack slots have a width, but signedness belongs to the instruction
// or storage location. Internally use the signed representation of each slot.
export const integer = type=>type==='int' || type==='long';
export const numeric = type=>integer(type) || type==='double';
const unsigned = (value,type)=>type==='long' ? fit64(value,'ulong') : value>>>0;

export function convert(op,value,type) {
  switch (op) {
    case 'Conv_U4': case 'Conv_I4': return Number(BigInt.asIntN(32,BigInt(value)));
    case 'Conv_I8': return value;
    case 'Conv_U8': return type==='int' ? value>>>0 : value;
    case 'Conv_R8': return Number(value);
    case 'Conv_R_Un': return Number(unsigned(value,type));
  }
}

export function calculate(op,a,b,type) {
  if (type==='double') return floating[op](a,b);
  const check = op.includes('_Ovf') ? checked : unchecked;
  const un = op.endsWith('_Un');
  const result = un
    ? arithmeticResult(mathOps.get(op),unsigned(a,type),unsigned(b,type),undefined,type==='int' ? 'uint' : 'ulong',check)
    : arithmeticResult(mathOps.get(op),a,b,undefined,type,check);
  return type==='int' ? result|0 : un ? fit64(result,'long') : result;
}

export function compare(op,a,b,type) {
  if (op.endsWith('_Un')) {
    if (type==='double') {
      if (Number.isNaN(a) || Number.isNaN(b)) return true;
    } else if (integer(type)) {
      a = unsigned(a,type);
      b = unsigned(b,type);
    }
  }
  // Relational comparisons of bigint and number are exact. Avoid implicit
  // conversion to a double for long operands outside the safe integer range.
  switch (comparisons.get(op)) {
    case '==': return a===b;
    case '!=': return a!==b;
    case '<': return a<b;
    case '>': return a>b;
    case '<=': return a<=b;
    case '>=': return a>=b;
  }
}
