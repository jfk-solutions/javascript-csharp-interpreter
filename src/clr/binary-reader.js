import { getMemoryStream } from './memory-stream.js';
import { encodingClasses, localEncoding } from './encoding.js';
import { byteArray } from './system/byte-codec.js';
import { compact } from '../integer.js';
import { makeDecimal } from '../decimal.js';
import { Thrown, makeException } from '../runtime/errors.js';
import { withCallContext } from '../runtime/host.js';

function fail(name,message,param) {
  throw new Thrown(makeException(name,message,null,param));
}
const eof = () => fail('EndOfStreamException','Unable to read beyond the end of the stream.');
const typed = (type,fn) => withCallContext(fn,(context,hints,...args)=>{
  context.type = type;
  return fn(...args);
});

export function binaryReader(context) {
  const {tick = ()=>{},tag} = context;
  const utf8 = encodingClasses(tick).UTF8Encoding();
  return (input,encoding = utf8,leaveOpen = false)=>{
    if (input == null) fail('ArgumentNullException','Missing stream.','input');
    if (encoding == null) fail('ArgumentNullException','Missing encoding.','encoding');
    if (typeof leaveOpen !== 'boolean') throw new TypeError('Expected boolean leaveOpen');
    const stream = getMemoryStream(input,context);
    if (!stream) throw new TypeError('Expected MemoryStream');
    if (!stream.canRead) fail('ArgumentException','Stream is not readable.','input');
    const codec = localEncoding(encoding,tick);
    const scratch = new Uint8Array(16);
    const view = new DataView(scratch.buffer);
    let closed = false;

    function check() {
      if (closed) fail('ObjectDisposedException','Cannot read a closed BinaryReader.');
    }
    function close() {
      if (!closed && !leaveOpen) stream.dispose();
      closed = true;
    }
    function exact(size) {
      check();
      if (stream.read(scratch,0,size) !== size) eof();
      return view;
    }
    function byte() { return exact(1).getUint8(0); }
    function readBytes(count) {
      check();
      if (!Number.isSafeInteger(count) || count < 0 || count > 2147483647)
        fail('ArgumentOutOfRangeException','Invalid byte count.','count');
      const length = Math.min(count,Math.max(0,stream.length-stream.position));
      if (length > 1048576) throw new RangeError('Byte array limit');
      const result = byteArray(new Array(length).fill(0));
      if (length) stream.read(result,0,length);
      return result;
    }
    function encodedInt() {
      let n = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        const next = byte();
        if (shift === 28 && next > 15) fail('FormatException','Invalid 7-bit integer.');
        n |= (next & 127) << shift;
        if (next < 128) return n;
      }
    }
    function encodedLong() {
      let n = 0n;
      for (let shift = 0n; shift <= 63n; shift += 7n) {
        const next = byte();
        if (shift === 63n && next > 1) fail('FormatException','Invalid 7-bit integer.');
        n |= BigInt(next & 127) << shift;
        if (next < 128) return compact(BigInt.asIntN(64,n));
      }
    }
    function readDecimal() {
      const data = exact(16);
      const flags = data.getUint32(12,true);
      const scale = (flags >>> 16) & 255;
      if (scale > 28 || (flags & 0x7f00ffff)) fail('IOException','Invalid decimal data.');
      const magnitude = data.getBigUint64(0,true) | BigInt(data.getUint32(8,true)) << 64n;
      const negative = !!(flags >>> 31);
      return makeDecimal(negative ? -magnitude : magnitude,scale,negative);
    }
    function readString() {
      const length = encodedInt();
      if (length < 0) fail('IOException','Invalid string length.');
      const data = readBytes(length);
      if (data.length !== length) eof();
      return codec.GetString(data);
    }
    // Read one UTF-16 code unit. Decode only a single character's bytes so
    // subsequent binary reads start at precisely the next stream position.
    function character(peek) {
      check();
      const start = stream.position;
      try {
        const step = codec.CodePage === 1200 || codec.CodePage === 1201 ? 2 : 1;
        const decoder = codec.IsSingleByte ? null : new TextDecoder(codec.WebName,{ignoreBOM:true});
        for (let offset = 0; offset < 4; offset += step) {
          if (stream.read(scratch,offset,step) !== step) return -1;
          if (decoder && !decoder.decode(scratch.subarray(offset,offset+step),{stream:true})) continue;
          const text = codec.GetString(scratch,0,offset+step);
          if (text.length !== 1) fail('ArgumentException','Character exceeds one UTF-16 code unit.');
          return text.charCodeAt(0);
        }
        return -1;
      } catch (error) {
        stream.position = start;
        throw error;
      } finally {
        if (peek) stream.position = start;
      }
    }
    function read(...args) {
      check();
      if (!args.length) return character(false);
      if (args.length !== 3) throw new TypeError('Expected buffer, index and count');
      return stream.read(...args);
    }
    const reader = Object.freeze({
      BaseStream:input, Close:close, Dispose:close,
      Read:typed('int',read), ReadBytes:typed('byte[]',readBytes),
      ReadByte:typed('byte',byte), ReadSByte:typed('sbyte',()=>exact(1).getInt8(0)),
      ReadBoolean:typed('bool',()=>byte() !== 0),
      ReadInt16:typed('short',()=>exact(2).getInt16(0,true)),
      ReadUInt16:typed('ushort',()=>exact(2).getUint16(0,true)),
      ReadInt32:typed('int',()=>exact(4).getInt32(0,true)),
      ReadUInt32:typed('uint',()=>exact(4).getUint32(0,true)),
      ReadInt64:typed('long',()=>compact(exact(8).getBigInt64(0,true))),
      ReadUInt64:typed('ulong',()=>compact(exact(8).getBigUint64(0,true))),
      ReadSingle:typed('float',()=>exact(4).getFloat32(0,true)),
      ReadDouble:typed('double',()=>exact(8).getFloat64(0,true)),
      ReadDecimal:typed('decimal',readDecimal),
      Read7BitEncodedInt64:typed('long',encodedLong),
      Read7BitEncodedInt:typed('int',encodedInt), ReadString:typed('string',readString),
      PeekChar:typed('int',()=>character(true)),
      ReadChar:typed('char',()=>{
        const code = character(false);
        if (code < 0) eof();
        return String.fromCharCode(code);
      })
    });
    tag?.(reader,'BinaryReader','System.IO.BinaryReader','IDisposable','System.IDisposable');
    return reader;
  };
}
