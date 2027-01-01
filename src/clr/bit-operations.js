import {compact} from '../integer.js';
import {withCallContext} from '../runtime/host.js';
import {simple} from '../runtime/types.js';

const typeOf = hint=>simple(hint?.boxedType ?? hint?.type);
function integer(value,type) {
  if (type==='char' && typeof value==='string' && value.length===1) return BigInt(value.charCodeAt(0));
  if (typeof value!=='bigint' && !Number.isSafeInteger(value))
    throw new TypeError('Expected an integer for BitOperations');
  return BigInt(value);
}
function unsigned(n,width) {
  if (BigInt.asUintN(width,n)!==n) throw new RangeError('Expected an unsigned '+width+'-bit integer');
  return n;
}
const bitLength = value=>value===0n ? 0 : value.toString(2).length;

function rotate(value,width,offset) {
  const shift = BigInt(offset & (width-1));
  return compact(BigInt.asUintN(width,(value<<shift) | (value>>(BigInt(width)-shift))));
}

// Each CRC32C overload consumes the full width of the data argument,
// including any leading zero bytes, starting at the least significant bit.
function crc32c(crc,data,hint) {
  const type = typeOf(hint);
  const n = integer(data,type);
  let width = 32;
  if (type==='byte') width=8;
  else if (type==='ushort' || type==='char') width=16;
  else if (type==='ulong' || type==='nuint' || type==='UIntPtr' || n>0xffffffffn) width=64;
  else if (type==='int' && hint.constant) width=n<=255n ? 8 : n<=65535n ? 16 : 32;
  let bits = unsigned(n,width);
  let result = Number(unsigned(crc,32));
  for (let i=0;i<width;i+=8) {
    result ^= Number(bits & 255n);
    bits >>= 8n;
    for (let j=0;j<8;j++) result = (result>>>1) ^ (result&1 ? 0x82f63b78 : 0);
  }
  return result>>>0;
}

export function bitOperations({tick}) {
  // Small UInt64 values are compacted to JS numbers too. The declared
  // parameter type still determines rotation width and result overloads.
  function operation(arity,result,compute,signed=false) {
    function invoke(call,hints,...args) {
      tick();
      if (args.length!==arity) throw new TypeError('Invalid BitOperations argument count');
      const type = typeOf(hints[0]);
      const n = integer(args[0],type);
      const native = type==='nuint' || type==='UIntPtr';
      const wide = native || type==='ulong' || type==='long' || type==='nint' || type==='IntPtr' ||
        n>0xffffffffn || n< -0x80000000n;
      const width = wide ? 64 : 32;
      if (signed && n<0n) {
        if (BigInt.asIntN(width,n)!==n) throw new RangeError('Invalid signed BitOperations argument');
      } else unsigned(n,width);
      call.type = result ?? (native ? 'nuint' : wide ? 'ulong' : 'uint');
      return compute(n,width,args[1],hints[1]);
    }
    return withCallContext((...args)=>invoke({},[],...args),invoke);
  }
  function rotation(direction) {
    return operation(2,null,(value,width,offset)=>{
      if (!Number.isInteger(offset) || (offset|0)!==offset) throw new TypeError('Expected an Int32 rotation offset');
      return rotate(value,width,direction*offset);
    });
  }
  const BitOperations = Object.freeze({
    IsPow2:operation(1,'bool',n=>n>0n && (n & (n-1n))===0n,true),
    LeadingZeroCount:operation(1,'int',(n,width)=>width-bitLength(n)),
    TrailingZeroCount:operation(1,'int',(n,width)=>n===0n ? width : bitLength(n & -n)-1,true),
    Log2:operation(1,'int',n=>Math.max(0,bitLength(n)-1)),
    PopCount:operation(1,'int',n=>{
      let total=0;
      while (n) { n &= n-1n; total++; }
      return total;
    }),
    RoundUpToPowerOf2:operation(1,null,(n,width)=>
      n===0n ? 0 : compact(BigInt.asUintN(width,1n << BigInt(bitLength(n-1n))))),
    RotateLeft:rotation(1),
    RotateRight:rotation(-1),
    Crc32C:operation(2,'uint',(crc,_,data,hint)=>crc32c(crc,data,hint))
  });
  return {globals:{BitOperations}};
}
