import { compact } from '../../integer.js';
import { Thrown, makeException } from '../../runtime/errors.js';
import { withArgumentTypes, withCallContext } from '../../runtime/host.js';
import { spanAccess } from '../../runtime/spans.js';
import { listStates } from '../sequence.js';

const limit = 2147483647;
const valid = n => Number.isInteger(n) && n >= -2147483648 && n <= limit;
const maxLong = (1n << 63n)-1n;
const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;

function outOfRange(param) {
  throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid random range.',null,param));
}

function bound(value,param) {
  if (typeof value!=='bigint' && !Number.isSafeInteger(value)) outOfRange(param);
  const n = BigInt(value);
  if (n < -1n-maxLong || n > maxLong) outOfRange(param);
  return n;
}

function destination(buffer,hint) {
  if (buffer==null) throw new Thrown(makeException('ArgumentNullException','Missing buffer.',null,'buffer'));
  const span = spanAccess(buffer,hint);
  if (span) {
    if (!/^Span<(?:byte|(?:System\.)?Byte)>$/.test(span.type)) throw new TypeError('Expected writable byte span');
    return {length:span.length,set:(i,value)=>span.at(i).set(value)};
  }
  const array = Array.isArray(buffer);
  if (listStates.has(buffer) || !array && !(buffer instanceof Uint8Array) ||
      Object.hasOwn(buffer,Symbol.for('csharp.dimensions')))
    throw new TypeError('Expected a byte array');
  const tag = Object.getOwnPropertyDescriptor(buffer,Symbol.for('csharp.arrayType'));
  if (tag && !['byte[]','Byte[]','System.Byte[]'].includes(tag.value)) throw new TypeError('Expected a byte array');
  return {
    length:array ? Object.getOwnPropertyDescriptor(buffer,'length').value : typedLength.call(buffer),
    set(i,value) {
      if (!Object.getOwnPropertyDescriptor(buffer,i)?.writable) throw new TypeError('Expected writable byte data');
      buffer[i] = value;
    }
  };
}

function typed(type,fn) {
  return withCallContext(fn,(context,_,...args)=>{
    context.type = type;
    return fn(...args);
  });
}

// Seeded System.Random uses a subtractive sequence with a 55-element ring.
// Use 32-bit intermediates to match C# unchecked arithmetic for large seeds.
function seeded(seed) {
  if (!valid(seed)) throw new RangeError('Invalid Random seed');
  const ring = new Int32Array(55);
  let current = 161803398 - Math.min(Math.abs(seed), limit);
  let next = 1;
  ring[54] = current;
  for (let i = 1; i < 55; i++) {
    ring[(21 * i) % 55 - 1] = next;
    let delta = (current - next) | 0;
    if (delta < 0) delta += limit;
    current = next;
    next = delta;
  }
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < 55; i++) {
      ring[i] -= ring[(i + 31) % 55];
      if (ring[i] < 0) ring[i] += limit;
    }
  }
  let index = 0;
  return () => {
    let n = ring[index] - ring[(index + 21) % 55];
    if (n === limit) n--;
    if (n < 0) n += limit;
    ring[index] = n;
    index = (index + 1) % 55;
    return n;
  };
}

export function random(seed,tick=()=>{}) {
  const draw = seed === undefined ? null : seeded(seed);
  const sample = draw ? () => draw() * (1 / limit) : Math.random;
  function bytes([hint],buffer) {
    const target = destination(buffer,hint);
    if (target.length>1048576) throw new RangeError('Random byte buffer limit exceeded');
    for (let i=0;i<target.length;i++) {
      tick();
      target.set(i,draw ? draw() & 255 : Math.floor(sample()*256));
    }
  }
  function nextLong(...args) {
    if (args.length>2) throw new TypeError('Expected zero, one or two Int64 arguments');
    const min = args.length===2 ? bound(args[0],'minValue') : 0n;
    const max = args.length ? bound(args.at(-1),'maxValue') : maxLong;
    if (min>max) outOfRange(args.length===1 ? 'maxValue' : 'minValue');
    const range = max-min;
    if (range<=1n) return compact(min);
    // Seeded .NET Random combines three draws, low bits first. Keep only
    // the required high bits and reject excess values to avoid modulo bias.
    const shift = BigInt(64-(range-1n).toString(2).length);
    for (;;) {
      tick();
      const bits = BigInt(Math.floor(sample()*2**22)) |
        (BigInt(Math.floor(sample()*2**22))<<22n) | (BigInt(Math.floor(sample()*2**20))<<44n);
      const candidate = bits >> shift;
      if (candidate<range) return compact(min+candidate);
    }
  }
  return Object.freeze({
    NextBytes:withArgumentTypes(buffer=>bytes([],buffer),bytes),
    NextInt64:typed('long',nextLong),
    NextDouble:typed('double',()=>sample()),
    NextSingle:typed('float',()=>{
      let n;
      do { n = Math.fround(sample()); if (n===1) tick(); } while (n === 1);
      return n;
    }),
    Next:typed('int',function(min = limit, max) {
      if (arguments.length === 0 && draw) return draw();
      if (max === undefined) [min, max] = [0, min];
      if (!valid(max)) outOfRange('maxValue');
      if (!valid(min) || max<min) outOfRange(arguments.length===1 ? 'maxValue' : 'minValue');
      if (draw && max - min > limit) {
        const magnitude = draw();
        const signed = draw() % 2 ? magnitude : -magnitude;
        return min + Math.floor((signed + limit - 1) / (2 * limit - 1) * (max - min));
      }
      return min + Math.floor(sample() * (max - min));
    }),
  });
}
