import {Thrown,makeException} from '../runtime/errors.js';
import {replaceCell} from '../runtime/bindings.js';
import {transferScalar} from './marshal-scalars.js';
import {withCallContext} from '../runtime/host.js';

const limit = 1048576;
const GCHandleType = Object.freeze({Weak:0,WeakTrackResurrection:1,Normal:2,Pinned:3});
function fail(type,message) { throw new Thrown(makeException(type,message)); }
function invalid(message) { fail('ArgumentException',message); }
function range(array,start,count,write=false) {
  if (!Array.isArray(array) || !Number.isSafeInteger(start) || !Number.isSafeInteger(count) ||
      start<0 || count<0 || count>limit || start+count>array.length)
    invalid('Expected a bounded byte array range');
  const type = Object.getOwnPropertyDescriptor(array,Symbol.for('csharp.arrayType'))?.value;
  if (type && !['byte[]','System.Byte[]','Byte[]'].includes(type)) invalid('Only byte arrays are supported');
  for (let i=start;i<start+count;i++) {
    const item = Object.getOwnPropertyDescriptor(array,i);
    if (!Number.isInteger(item?.value) || item.value<0 || item.value>255 || write && !item.writable)
      invalid('Expected byte array storage');
  }
}
function copyBytes(array,start,count) {
  range(array,start,count);
  const bytes = new Uint8Array(count);
  for (let i=0;i<count;i++) bytes[i] = array[start+i];
  return bytes;
}
function storeBytes(array,start,bytes) {
  range(array,start,bytes.length,true);
  for (let i=0;i<bytes.length;i++) array[start+i] = bytes[i];
}

// Addresses are opaque capabilities, local to one interpreter session.
// Pinned addresses retain their byte[] until Free; no native pointer exists.
export function virtualMemory(context,resolve,scalarType) {
  const {tick,tag,scriptType,descriptorType} = context;
  let blocks = new WeakMap();
  const handles = new WeakMap();
  context.signal?.addEventListener('abort',()=>{ blocks = new WeakMap(); },{once:true});
  let total = 0, count = 0;
  function allocate(size,pinned) {
    tick();
    if (!Number.isSafeInteger(size) || size<0 || size>limit) invalid('Invalid virtual allocation size');
    if (total+size>16*limit || count>=4096) throw new RangeError('Virtual allocation limit');
    const address = Object.freeze(Object.create(null));
    blocks.set(address,{size,pinned,bytes:pinned ? null : new Uint8Array(size)});
    tag(address,'IntPtr','System.IntPtr','nint');
    total += size;
    count++;
    return address;
  }
  function block(address,length=0) {
    tick();
    const item = blocks.get(address);
    if (!item || length>item.size) invalid('Invalid virtual address or buffer length');
    for (let i=0;i<length;i+=256) tick();
    return item;
  }
  function free(address,pinned) {
    const item = block(address);
    if (!!item.pinned!==pinned) invalid('Wrong virtual allocation owner');
    blocks.delete(address);
    total -= item.size;
    count--;
  }
  function read(item,length) {
    return item.pinned ? copyBytes(item.pinned,0,length) : item.bytes.subarray(0,length);
  }
  function write(item,bytes) {
    if (item.pinned) storeBytes(item.pinned,0,bytes);
    else item.bytes.set(bytes);
  }
  function Copy(source,second,third,length) {
    if (!Number.isSafeInteger(length) || length<0) invalid('Invalid copy length');
    if (blocks.has(source)) storeBytes(second,third,read(block(source,length),length));
    else write(block(third,length),copyBytes(source,second,length));
  }
  function transfer(view,layout,offset,writing,value) {
    tick();
    if (layout.scalar) return transferScalar(view,layout.scalar,offset,writing,value);
    if (!writing) value = context.emptyStruct(layout.declaration);
    if (scriptType(value)!==layout.declaration) invalid('Expected matching struct type');
    const fields = context.structStorage(value);
    const inline = layout.count>1 ? context.inlineStorage(value) : undefined;
    if (layout.explicit && writing) {
      let end = 0;
      for (const member of layout.members.slice().sort((a,b)=>a.offset-b.offset)) {
        if (member.offset<end) invalid('Cannot serialize overlapping fields');
        end = member.offset+member.size;
      }
    }
    for (let i=0;i<layout.count;i++) for (const member of layout.members) {
      const storage = inline ? inline.at(i) : fields.get(member.field);
      if (!storage) invalid('Unknown struct storage');
      const start = offset+i*layout.stride+member.offset;
      if (member.field.bufferSize) {
        const data = storage.get();
        for (let j=0;j<member.count;j++) {
          const result = transfer(view,member.layout,start+j*member.layout.size,writing,data[j]);
          if (!writing) data[j] = result;
        }
      } else {
        const result = transfer(view,member.layout,start,writing,writing ? storage.get() : undefined);
        if (!writing) replaceCell(storage,result);
      }
    }
    return value;
  }
  function StructureToPtr(value,address,deleteOld,hint) {
    if (typeof deleteOld!=='boolean') invalid('Expected a delete flag');
    const layout = resolve(scriptType(value) ?? scalarType(value,hint));
    const item = block(address,layout.size);
    const bytes = new Uint8Array(layout.size);
    transfer(new DataView(bytes.buffer),layout,0,true,value);
    write(item,bytes);
  }
  function fromPointer(address,type) {
    if (!type) invalid('Expected a local struct type');
    const layout = resolve(type);
    const bytes = read(block(address,layout.size),layout.size);
    return transfer(new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),layout,0,false);
  }
  const GCHandle = Object.freeze({
    Alloc(array,kind) {
      if (kind!==GCHandleType.Pinned || !Array.isArray(array)) invalid('Expected a pinned byte array');
      if (array.length>limit) invalid('Invalid pinned array length');
      for (let i=0;i<array.length;i+=256) tick();
      range(array,0,array.length);
      const address = allocate(array.length,array);
      const handle = Object.freeze(Object.create(null));
      handles.set(handle,address);
      tag(handle,'GCHandle','System.Runtime.InteropServices.GCHandle');
      return handle;
    }
  });
  function member(value,key) {
    const address = handles.get(value);
    if (!address) return;
    if (key==='IsAllocated') return {get:()=>blocks.has(address),type:'bool'};
    if (key==='AddrOfPinnedObject') return {get:()=>()=>{block(address);return address;}};
    if (key==='Free') return {get:()=>()=>free(address,true)};
  }
  return {globals:{GCHandle,GCHandleType},fromPointer,member,methods:{
    AllocHGlobal:size=>allocate(size),FreeHGlobal:address=>free(address,false),Copy,
    StructureToPtr:withCallContext(StructureToPtr,(_,[hint],value,address,flag)=>
      StructureToPtr(value,address,flag,hint?.boxedType ?? hint?.type)),
    PtrToStructure:(address,type)=>fromPointer(address,descriptorType(type))
  }};
}
