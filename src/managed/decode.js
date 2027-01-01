import {compact} from '../integer.js';
import {jumps} from '../cil/instructions.js';

// ECMA-335 partition III. Only opcodes understood by the shared CIL verifier
// are decoded. Method and string tokens are resolved by the metadata reader.
const simple = new Map([
  [0x00,'Nop'], [0x14,'Ldnull'], [0x25,'Dup'], [0x26,'Pop'], [0x2a,'Ret'],
  [0x58,'Add'], [0x59,'Sub'], [0x5a,'Mul'], [0x5b,'Div'], [0x5c,'Div_Un'],
  [0x5d,'Rem'], [0x5e,'Rem_Un'], [0x5f,'And'], [0x60,'Or'], [0x61,'Xor'],
  [0x62,'Shl'], [0x63,'Shr'], [0x64,'Shr_Un'], [0x65,'Neg'], [0x66,'Not'],
  [0x69,'Conv_I4'], [0x6a,'Conv_I8'], [0x6c,'Conv_R8'], [0x6d,'Conv_U4'],
  [0x6e,'Conv_U8'], [0x76,'Conv_R_Un'],
  [0xd6,'Add_Ovf'], [0xd7,'Add_Ovf_Un'], [0xd8,'Mul_Ovf'], [0xd9,'Mul_Ovf_Un'],
  [0xda,'Sub_Ovf'], [0xdb,'Sub_Ovf_Un'],
  [0xfe01,'Ceq'], [0xfe02,'Cgt'], [0xfe03,'Cgt_Un'], [0xfe04,'Clt'], [0xfe05,'Clt_Un']
]);
const variables = new Map([
  [0x0e,'Ldarg'], [0x10,'Starg'], [0x11,'Ldloc'], [0x13,'Stloc'],
  [0xfe09,'Ldarg'], [0xfe0b,'Starg'], [0xfe0c,'Ldloc'], [0xfe0e,'Stloc']
]);
// Short and long encodings have identical ordering.
const branches = [
  'Br','Brfalse','Brtrue','Beq','Bge','Bgt','Ble','Blt',
  'Bne_Un','Bge_Un','Bgt_Un','Ble_Un','Blt_Un'
];

export function decodeIL(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected CIL bytes');
  if (!bytes.byteLength) throw new SyntaxError('Empty CIL body');
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const code = [], offsets = new Map();
  let at = 0, targets = 0;
  function take(length) {
    const start = at;
    if (length>view.byteLength-start) throw new SyntaxError('Truncated CIL at offset '+start);
    at += length;
    return start;
  }

  while (at<view.byteLength) {
    if (code.length>=8192) throw new RangeError('CIL instruction limit exceeded');
    const start = at;
    offsets.set(start,code.length);
    let id = view.getUint8(take(1));
    if (id===0xfe) id = 0xfe00 | view.getUint8(take(1));
    let op, arg;
    if (id>=0x02 && id<=0x0d) {
      op = id<0x06 ? 'Ldarg' : id<0x0a ? 'Ldloc' : 'Stloc';
      arg = (id-2)&3;
    } else if (variables.has(id)) {
      op = variables.get(id);
      arg = id<0x100 ? view.getUint8(take(1)) : view.getUint16(take(2),true);
    } else if (id>=0x15 && id<=0x1e) {
      op = 'Ldc_I4';
      arg = id-0x16;
    } else if (id>=0x2b && id<=0x44) {
      const short = id<0x38;
      op = branches[id-(short ? 0x2b : 0x38)];
      const displacement = short ? view.getInt8(take(1)) : view.getInt32(take(4),true);
      arg = at+displacement;
    } else switch (id) {
      case 0x1f: op = 'Ldc_I4'; arg = view.getInt8(take(1)); break;
      case 0x20: op = 'Ldc_I4'; arg = view.getInt32(take(4),true); break;
      case 0x21: op = 'Ldc_I8'; arg = compact(view.getBigInt64(take(8),true)); break;
      case 0x23: op = 'Ldc_R8'; arg = view.getFloat64(take(8),true); break;
      case 0x28: case 0x72:
        op = id===0x28 ? 'Call' : 'Ldstr';
        arg = view.getUint32(take(4),true);
        break;
      case 0x45: {
        op = 'Switch';
        const length = view.getUint32(take(4),true);
        targets += length;
        if (targets>8192) throw new RangeError('CIL switch target limit exceeded');
        // Every offset is relative to the byte after the entire table.
        const table = take(4*length);
        arg = Array.from({length},(_,i)=>at+view.getInt32(table+i*4,true));
        break;
      }
      default:
        op = simple.get(id);
        if (!op) throw new SyntaxError('Unsupported CIL opcode 0x'+id.toString(16)+' at offset '+start);
    }
    code.push({op,arg});
  }
  // Resolve only instruction boundaries, including for unreachable jumps.
  function target(offset) {
    const index = offsets.get(offset);
    if (index===undefined) throw new SyntaxError('Invalid CIL branch target '+offset);
    return index;
  }
  for (const instruction of code) {
    if (jumps.has(instruction.op)) instruction.arg = target(instruction.arg);
    else if (instruction.op==='Switch') instruction.arg = instruction.arg.map(target);
  }
  return code;
}
