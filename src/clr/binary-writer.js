import { getMemoryStream } from './memory-stream.js';
import { encodings, localEncoding } from './encoding.js';
import { withArgumentTypes } from '../runtime/host.js';
import { simple } from '../runtime/types.js';
import { Thrown, makeException } from '../runtime/errors.js';
import { decimalParts, isDecimal } from '../decimal.js';

const formats = new Map([
  ['byte',[1,'setUint8']], ['sbyte',[1,'setInt8']],
  ['short',[2,'setInt16']], ['ushort',[2,'setUint16']],
  ['int',[4,'setInt32']], ['uint',[4,'setUint32']],
  ['long',[8,'setBigInt64']], ['ulong',[8,'setBigUint64']],
  ['float',[4,'setFloat32']], ['double',[8,'setFloat64']]
]);

function prefix(value,bits) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value)) throw new TypeError('Expected integer');
  let n = BigInt.asUintN(bits,BigInt(value));
  const result = [];
  while (n >= 128n) {
    result.push(Number(n & 127n) | 128);
    n >>= 7n;
  }
  result.push(Number(n));
  return result;
}

export function binaryWriter(context) {
  const {tick = ()=>{},tag} = context;
  return (value,encoding,leaveOpen=false)=>{
    const stream = getMemoryStream(value,context);
    if (!stream) throw new TypeError('Expected a local MemoryStream');
    if (!stream.canWrite) throw new Thrown(makeException('ArgumentException','Stream was not writable.'));
    if (typeof leaveOpen!=='boolean') throw new TypeError('Expected leaveOpen flag');
    const codec = encoding===undefined ? encodings(tick).UTF8 : localEncoding(encoding,tick);
    function close() {
      if (!leaveOpen) stream.dispose();
    }
    function output(bytes) {
      stream.write(bytes,0,bytes.length);
    }
    function write(types,data,...args) {
      let type = simple(types[0] ?? '');
      if (Array.isArray(data)) {
        const [start,count] = args.length ? args : [0,data.length];
        if (args.length && args.length!==2) throw new TypeError('Expected index and count');
        if (type==='char[]') output(codec.GetBytes(data,start,count));
        else stream.write(data,start,count);
        return;
      }
      if (args.length) throw new TypeError('Expected one value');
      if (typeof data==='string') {
        if (type==='char' && (data.length!==1 || /[\ud800-\udfff]/.test(data)))
          throw new Thrown(makeException('ArgumentException','Invalid standalone character.'));
        const bytes = codec.GetBytes(data);
        if (type!=='char') output(prefix(bytes.length,32));
        output(bytes);
        return;
      }
      if (typeof data==='boolean') return output([data ? 1 : 0]);
      if (isDecimal(data)) {
        const {coefficient,scale,negative} = decimalParts(data);
        const view = new DataView(new ArrayBuffer(16));
        const magnitude = negative ? -coefficient : coefficient;
        view.setBigUint64(0,magnitude,true);
        view.setUint32(8,Number(magnitude>>64n),true);
        view.setUint32(12,(scale<<16) | (negative ? 0x80000000 : 0),true);
        return output(Array.from(new Uint8Array(view.buffer)));
      }
      if (typeof data!=='number' && typeof data!=='bigint') throw new TypeError('Expected binary scalar or array');
      if (!formats.has(type)) type = typeof data==='bigint' ? 'long' : Number.isInteger(data) ? 'int' : 'double';
      const [size,method] = formats.get(type);
      const view = new DataView(new ArrayBuffer(size));
      view[method](0,method.startsWith('setBig') ? BigInt(data) : Number(data),true);
      output(Array.from(new Uint8Array(view.buffer)));
    }
    const writer = Object.freeze({
      BaseStream:value, Flush:()=>value.Flush(), Close:close, Dispose:close,
      Seek:(offset,origin)=>value.Seek(offset,origin),
      Write:withArgumentTypes((...args)=>write([],...args),write),
      Write7BitEncodedInt:n=>output(prefix(n,32)),
      Write7BitEncodedInt64:n=>output(prefix(n,64))
    });
    tag?.(writer,'BinaryWriter','System.IO.BinaryWriter','IDisposable','System.IDisposable');
    return writer;
  };
}
