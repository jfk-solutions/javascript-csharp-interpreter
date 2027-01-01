import {fit64} from '../integer.js';
import {jumps} from './instructions.js';

// Boolean signatures keep their reflection identity. The CLI evaluation
// stack carries int32, and bool storage truncates to an unsigned byte.
export const stackType = type=>type==='bool' || type==='uint' ? 'int' : type==='ulong' ? 'long' : type;
export const fromStack = (value,type)=>type==='bool' ? (value & 255)!==0 :
  type==='uint' ? value>>>0 : type==='ulong' ? fit64(value,'ulong') : value;
export function wide(value,unsigned=false) {
  return typeof value==='bigint'
    ? (unsigned ? BigInt.asUintN(64,value) : BigInt.asIntN(64,value))===value
    : Number.isSafeInteger(value) && (!unsigned || value>=0);
}
const byteStore = {op:'Call',arg:{inputs:['int'],result:'int',invoke:([n])=>n & 255}};

export function instructions(records,locals,parameters,offset = target=>target.pc) {
  const code = [], offsets = [];
  for (const record of records) {
    offsets.push(code.length);
    if (record.op==='Stloc' && locals[record.arg]==='bool' ||
        record.op==='Starg' && parameters[record.arg]==='bool') code.push(byteStore);
    code.push(record);
  }
  // Labels address original instructions, including any store conversion.
  return code.map(({op,arg})=>({op,arg:jumps.has(op) ? offsets[offset(arg)] :
    op==='Switch' ? arg.map(target=>offsets[offset(target)]) : arg}));
}

export function toStack(value,type,stringType,reference,fail) {
  const valid = type==='int' ? Number.isInteger(value) && (value|0)===value
    : type==='uint' ? Number.isInteger(value) && (value>>>0)===value
    : type==='long' || type==='ulong' ? wide(value,type==='ulong')
    : type==='bool' ? typeof value==='boolean'
    : type==='double' ? typeof value==='number'
    : type===stringType ? value===null || typeof value==='string'
    : value===null || reference(value,type);
  if (!valid) fail('Invalid dynamic method argument or result');
  if (type==='uint') return value|0;
  if (type==='long' || type==='ulong') return fit64(value,'long');
  return type==='bool' ? Number(value) : value;
}
