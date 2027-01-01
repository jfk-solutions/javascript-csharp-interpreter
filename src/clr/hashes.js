import {sha256,sha384,sha512} from '@noble/hashes/sha2.js';
import {byteArray,byteDestinationLength,copyBytes,writeBuffer} from './system/byte-codec.js';
import {getMemoryStream} from './memory-stream.js';
import {Thrown,makeException} from '../runtime/errors.js';
import {inferOutType,isReference} from '../runtime/references.js';

const ns = 'System.Security.Cryptography.';
function fail(name,message,param) {
  throw new Thrown(makeException(name,message,null,param));
}
const result = bytes=>byteArray(Array.from(bytes));

export function hashes(context) {
  const {tick,tag} = context;
  function digest(hash,source,range) {
    if (source==null) fail('ArgumentNullException','Missing hash input.','source');
    const stream = getMemoryStream(source,context);
    if (!stream) return hash(copyBytes(tick,source,...range));
    if (range.length) throw new TypeError('Stream hashing starts at the current position');
    // Read through the private session interface, keeping the stream open.
    const count = Math.max(0,stream.length-stream.position);
    if (count>1048576) throw new RangeError('Byte buffer limit');
    const bytes = new Uint8Array(count);
    stream.read(bytes,0,count);
    return hash(bytes);
  }
  function algorithm(name,hash) {
    const size = hash.outputLen;
    function Create(...args) {
      if (args.length) throw new TypeError('Expected parameterless Create');
      let last = null, disposed = false;
      function check() {
        if (disposed) fail('ObjectDisposedException','Hash algorithm has been disposed.');
      }
      function dispose() {
        disposed = true;
        last = null;
      }
      const instance = {
        HashSize:size*8,
        get Hash() { check(); return last && result(last); },
        ComputeHash(source,...range) {
          check();
          if (range.length && range.length!==2) throw new TypeError('Expected offset and count');
          last = digest(hash,source,range);
          return result(last);
        },
        Dispose:dispose,Clear:dispose
      };
      tag(instance,name,ns+name,'HashAlgorithm',ns+'HashAlgorithm','IDisposable','System.IDisposable');
      return Object.freeze(instance);
    }
    function HashData(source,...output) {
      if (output.length>1) throw new TypeError('Expected a source and optional destination');
      if (output.length && byteDestinationLength(output[0])<size)
        fail('ArgumentException','Destination is too short.','destination');
      const bytes = digest(hash,source,[]);
      if (!output.length) return result(bytes);
      if (!writeBuffer(tick,output[0],'byte',undefined,bytes))
        fail('ArgumentException','Destination is too short.','destination');
      return size;
    }
    function TryHashData(source,destination,written) {
      if (!isReference(written) || written.modifier!=='out' ||
          written.type && !['var','int','Int32','System.Int32'].includes(written.type))
        throw new TypeError('Expected out int');
      inferOutType(written,'int');
      if (getMemoryStream(source,context)) throw new TypeError('Expected byte data');
      const count = byteDestinationLength(destination)<size ? 0 : HashData(source,destination);
      written.set(count,'int');
      return count!==0;
    }
    return Object.freeze({Create,HashData,TryHashData,HashSizeInBits:size*8,HashSizeInBytes:size});
  }
  return {globals:{
    SHA256:algorithm('SHA256',sha256),
    SHA384:algorithm('SHA384',sha384),
    SHA512:algorithm('SHA512',sha512)
  }};
}
