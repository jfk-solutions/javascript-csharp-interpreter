import { compact } from '../integer.js';
import { Thrown, makeException } from '../runtime/errors.js';
import { withCallContext } from '../runtime/host.js';
import { inferOutType, isReference } from '../runtime/references.js';
import { spanAccess } from '../runtime/spans.js';
import { simple } from '../runtime/types.js';
import { listStates } from './sequence.js';

const formats = [
  ['Int16','short',2,'Int16'], ['UInt16','ushort',2,'Uint16'],
  ['Int32','int',4,'Int32'], ['UInt32','uint',4,'Uint32'],
  ['Int64','long',8,'BigInt64'], ['UInt64','ulong',8,'BigUint64'],
  ['Single','float',4,'Float32'], ['Double','double',8,'Float64']
];
const integers = new Map(formats.slice(0,6).map(([,type,,format])=>[type,format]));
const arrayType = Symbol.for('csharp.arrayType');
const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;
const fail = (name,message)=>{ throw new Thrown(makeException(name,message)); };

function buffer(value,hint,writing) {
  const span = spanAccess(value,hint);
  if (writing && simple(hint)==='ReadOnlySpan') throw new TypeError('Expected writable span');
  if (span) {
    if (writing && span.type.startsWith('ReadOnlySpan')) throw new TypeError('Expected writable span');
    return {
      type:simple(span.type.slice(span.type.indexOf('<')+1,-1)), length:span.length,
      get:i=>span.at(i).get(), set:(i,v)=>span.at(i).set(v)
    };
  }
  if (value===null) value = [];
  const array = Array.isArray(value);
  if (listStates.has(value) || !array && !(value instanceof Uint8Array) ||
      Object.hasOwn(value,Symbol.for('csharp.dimensions')))
    throw new TypeError('Expected a one-dimensional array or managed span');
  const length = array ? Object.getOwnPropertyDescriptor(value,'length').value : typedLength.call(value);
  const declared = Object.getOwnPropertyDescriptor(value,arrayType)?.value ?? hint;
  const type = array && typeof declared==='string' && declared.endsWith('[]') ? simple(declared.slice(0,-2)) : 'byte';
  return {
    type,length,
    get(i) {
      const slot = Object.getOwnPropertyDescriptor(value,i);
      if (!slot || !Object.hasOwn(slot,'value') || writing && !slot.writable)
        throw new TypeError('Expected accessible array data');
      return slot.value;
    },
    set(i,v) { value[i]=v; }
  };
}

function encode(view,format,value,little) {
  if (format.startsWith('Big')) {
    if (typeof value!=='bigint' && !Number.isSafeInteger(value)) throw new TypeError('Expected 64-bit integer');
    value = BigInt(value);
  } else if (typeof value!=='number' || !format.startsWith('Float') && !Number.isInteger(value))
    throw new TypeError('Expected numeric value');
  view['set'+format](0,value,little);
}

function decode(view,format,little) {
  const value = view['get'+format](0,little);
  return typeof value==='bigint' ? compact(value) : value;
}

export function binaryPrimitives({tick}) {
  const methods = Object.create(null), results = new Map();
  function define(name,result,invoke) {
    methods[name] = withCallContext((...args)=>invoke({},[],...args),invoke);
    results.set(name,result);
  }
  for (const [name,type,width,format] of formats) {
    for (const little of [true,false]) for (const writing of [true,false]) for (const attempt of [true,false]) {
      const method = (attempt?'Try':'')+(writing?'Write':'Read')+name+(little?'LittleEndian':'BigEndian');
      const result = attempt ? 'bool' : writing ? 'void' : type;
      define(method,result,(context,hints,data,value)=>{
        context.type = result;
        const bytes = buffer(data,hints[0]?.type,writing);
        if (bytes.type!=='byte') throw new TypeError('Expected byte buffer');
        if (!writing && attempt) {
          if (!isReference(value) || value.modifier!=='out') throw new TypeError('Expected out argument');
          inferOutType(value,type);
        }
        if (bytes.length<width) {
          if (!attempt) fail('ArgumentOutOfRangeException','Buffer is too short');
          if (!writing) value.set(0,type);
          return false;
        }
        const view = new DataView(new ArrayBuffer(width));
        if (writing) encode(view,format,value,little);
        // Check all required slots before modifying the first byte.
        for (let i=0;i<width;i++) {
          tick();
          const item = bytes.get(i);
          if (!writing) {
            if (!Number.isInteger(item) || item<0 || item>255) throw new TypeError('Expected byte data');
            view.setUint8(i,item);
          }
        }
        if (writing) {
          for (let i=0;i<width;i++) bytes.set(i,view.getUint8(i));
          return attempt ? true : undefined;
        }
        const output = decode(view,format,little);
        if (!attempt) return output;
        value.set(output,type);
        return true;
      });
    }
  }

  define('ReverseEndianness',undefined,(context,hints,...args)=>{
    const view = new DataView(new ArrayBuffer(8));
    if (args.length===1) {
      const type = simple(hints[0]?.type) ?? (typeof args[0]==='bigint'?'long':'int');
      context.type = type;
      if (type==='byte' || type==='sbyte') {
        if (!Number.isInteger(args[0])) throw new TypeError('Expected integer');
        return args[0];
      }
      const format = integers.get(type);
      if (!format) throw new TypeError('Expected integer');
      encode(view,format,args[0],true);
      return decode(view,format,false);
    }
    if (args.length!==2) throw new TypeError('Expected an integer or two spans');
    context.type = 'void';
    const input = buffer(args[0],hints[0]?.type,false), output = buffer(args[1],hints[1]?.type,true);
    const format = integers.get(input.type);
    if (!format || output.type!==input.type) throw new TypeError('Expected matching integer spans');
    if (output.length<input.length) fail('ArgumentException','Destination is too short');
    if (input.length>100000) throw new RangeError('Array size limit');
    // Stage results so overlapping slices work in either direction.
    const reversed = [];
    for (let i=0;i<input.length;i++) {
      tick();
      output.get(i);
      encode(view,format,input.get(i),true);
      reversed.push(decode(view,format,false));
    }
    for (let i=0;i<reversed.length;i++) output.set(i,reversed[i]);
  });
  const BinaryPrimitives = Object.freeze(methods);
  return {
    globals:{BinaryPrimitives},
    member(value,key) {
      if (value===BinaryPrimitives && results.has(key))
        return {result:results.get(key),get:()=>methods[key]};
    }
  };
}
