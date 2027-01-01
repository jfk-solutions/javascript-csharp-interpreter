import { Thrown, makeException } from '../runtime/errors.js';
import { compact } from '../integer.js';
import { decimalParts, isDecimal, makeDecimal } from '../decimal.js';
import { guidMember, newGuid } from './system/guid.js';

const formats = new Map(Object.entries({
  byte:'Uint8', sbyte:'Int8', short:'Int16', ushort:'Uint16', int:'Int32', uint:'Uint32',
  long:'BigInt64', ulong:'BigUint64', float:'Float32', double:'Float64', bool:'Int32'
}));

function invalid(message) {
  throw new Thrown(makeException('ArgumentException',message));
}

// DECIMAL stores flags, high 32 bits and low 64 bits, in that order.
// Validate the flags before constructing a value so malformed bytes cannot
// silently get rounded or normalized into an unrelated number.
function transferDecimal(view,offset,writing,value) {
  if (writing) {
    if (!isDecimal(value)) invalid('Expected Decimal');
    const {coefficient,scale,negative} = decimalParts(value);
    const magnitude = negative ? -coefficient : coefficient;
    view.setUint32(offset,(negative ? 0x80000000 : 0) | (scale << 16),true);
    view.setUint32(offset+4,Number(magnitude >> 64n),true);
    view.setBigUint64(offset+8,magnitude,true);
    return;
  }
  const flags = view.getUint32(offset,true);
  const scale = (flags >>> 16) & 255, negative = !!(flags & 0x80000000);
  if ((flags & 0x7f00ffff) || scale>28) invalid('Invalid Decimal flags');
  const magnitude = (BigInt(view.getUint32(offset+4,true)) << 64n) | view.getBigUint64(offset+8,true);
  return makeDecimal(negative ? -magnitude : magnitude,scale,negative);
}

export function transferScalar(view,type,offset,writing,value) {
  if (!Number.isSafeInteger(offset) || offset<0) invalid('Invalid scalar offset');
  if (type==='decimal') return transferDecimal(view,offset,writing,value);
  if (type==='Guid') {
    if (offset+16>view.byteLength) invalid('Invalid Guid range');
    const bytes = new Uint8Array(view.buffer,view.byteOffset+offset,16);
    if (!writing) return newGuid(bytes);
    const writer = guidMember(value,'TryWriteBytes');
    if (!writer) invalid('Expected Guid');
    writer.get()(bytes);
    return;
  }
  if (type==='char') {
    // ANSI bytes above ASCII depend on a platform code page.
    if (writing && (typeof value!=='string' || value.length!==1)) invalid('Expected Char');
    const code = writing ? value.charCodeAt(0) : view.getUint8(offset);
    if (code>127) invalid('Only ASCII chars are supported in ANSI layouts');
    if (!writing) return String.fromCharCode(code);
    view.setUint8(offset,code);
    return;
  }
  const format = formats.get(type);
  if (!format) invalid('Unsupported marshaled scalar');
  if (writing) {
    if (type==='bool') {
      if (typeof value!=='boolean') invalid('Expected Boolean');
      value = +value;
    } else if (type==='long' || type==='ulong') {
      if (typeof value!=='bigint' && !Number.isSafeInteger(value)) invalid('Expected 64-bit integer');
      value = BigInt(value);
    } else if (typeof value!=='number') invalid('Expected numeric field');
    view['set'+format](offset,value,true);
    return;
  }
  const result = view['get'+format](offset,true);
  return type==='bool' ? result!==0 : typeof result==='bigint' ? compact(result) : result;
}
