import { Thrown } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { spanAccess } from '../runtime/spans.js';

const limit = 1048576;
const arrayType = Symbol.for('csharp.arrayType');
const SeekOrigin = Object.freeze({Begin:0, Current:1, End:2});
const streams = new WeakMap();

// Only sibling CLR modules receive this interface. Never invoke a supplied
// stream-shaped object's Read or Write methods on behalf of a script.
export function getMemoryStream(value,context) {
  const stream = streams.get(value);
  if (stream && (context === undefined || stream.owner === context)) return stream;
}

function fail(Name,Message) {
  throw new Thrown({Name,Message});
}
function nonnegative(value) {
  if (typeof value === 'bigint') value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)
    fail('ArgumentOutOfRangeException','Invalid stream position, count or capacity.');
  return value;
}
function bounded(value) {
  if (value > limit) throw new RangeError('MemoryStream size limit exceeded');
  return value;
}
function byte(value) {
  if (!Number.isInteger(value) || value < 0 || value > 255) throw new TypeError('Expected a byte');
  return value;
}
const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;
function arrayLength(buffer) {
  if (buffer == null) fail('ArgumentNullException','Missing byte array.');
  if (buffer instanceof Uint8Array) return typedLength.call(buffer);
  if (!Array.isArray(buffer)) throw new TypeError('Expected a byte array');
  const element = Object.getOwnPropertyDescriptor(buffer,arrayType)?.value;
  if (element && !['byte[]','Byte[]','System.Byte[]'].includes(element)) throw new TypeError('Expected a byte array');
  return buffer.length;
}
function range(length,start,count) {
  nonnegative(start);
  nonnegative(count);
  if (start > length-count) fail('ArgumentException','Range exceeds the byte array.');
}
function readAt(array,index) {
  return byte(Object.getOwnPropertyDescriptor(array,index)?.value);
}
function writeAt(array,index,value) {
  if (!Object.getOwnPropertyDescriptor(array,index)?.writable) throw new TypeError('Expected writable byte data');
  array[index] = value;
}
function byteArray(length) {
  return Object.defineProperty(new Array(length),arrayType,{value:'byte[]'});
}

export function bufferAccess(buffer,offset,count,type,write) {
  const span = spanAccess(buffer,type);
  if (span) {
    if (!/<(?:byte|(?:System\.)?Byte)>$/.test(span.type) || write && span.type.startsWith('ReadOnlySpan'))
      throw new TypeError('Expected a compatible byte span');
    if (offset !== undefined || count !== undefined) throw new TypeError('Expected a single span');
    return {count:span.length,get:i=>byte(span.at(i).get()),set:(i,v)=>span.at(i).set(v)};
  }
  const length = arrayLength(buffer);
  if (offset === undefined && count === undefined) [offset,count] = [0,length];
  range(length,offset,count);
  return {count,get:i=>readAt(buffer,offset+i),set:(i,v)=>writeAt(buffer,offset+i,v)};
}

export function memoryStream(context = {}) {
  const {tick = () => {},tag} = context;
  // Memory operations finish inline. Check cancellation before touching a
  // buffer, and leave step limits and invalid host access as synchronous errors.
  function runAsync(token,operation) {
    let value,error;
    if (token != null) {
      if (!context.cancellationError) throw new TypeError('Expected CancellationToken');
      error = context.cancellationError(token);
    }
    if (!error) {
      try { value = operation(); }
      catch (reason) {
        if (!(reason instanceof Thrown)) throw reason;
        error = reason;
      }
    }
    if (context.completedTask) return context.completedTask(value,error);
    if (!error) return Promise.resolve(value);
    // Programs can use await without importing System.Threading.Tasks.
    const task = Promise.reject(error);
    task.catch(()=>{});
    return task;
  }
  function asyncBuffer(fn) {
    function invoke([type],buffer,...args) {
      if (args.length > 3) throw new TypeError('Unexpected buffer arguments');
      const [offset,count,token] = args.length >= 2 ? args : [undefined,undefined,args[0]];
      return runAsync(token,()=>fn(buffer,offset,count,type));
    }
    return withArgumentTypes((...args)=>invoke([],...args),invoke);
  }
  function MemoryStream(...args) {
    return createStream(args);
  }
  function createStream(args,commit,initial,readable=true,append=false) {
    let dirty = false;
    const [input,index,count,editable,visible] = args;
    const expandable = !args.length || typeof input === 'number';
    let writable = true, exposable = expandable, open = true;
    let data, origin = 0, position = 0, length = 0, capacity = 0;
    if (expandable) {
      if (args.length > 1) throw new TypeError('Expected a capacity');
      data = byteArray(0);
      resize(nonnegative(input ?? 0));
    } else {
      data = input;
      const total = arrayLength(input);
      if (args.length <= 2) {
        capacity = length = bounded(total);
        writable = args.length === 1 || index === true;
      } else {
        range(total,index,count);
        origin = index;
        capacity = length = bounded(count);
        writable = args.length === 3 || editable === true;
        exposable = visible === true;
      }
    }

    // A writable virtual handle edits its own copy until Flush or Dispose.
    // Earlier read-only handles keep seeing their original snapshots.
    if (initial?.length) {
      const size = bounded(initial.length);
      data = byteArray(size);
      for (let i=0;i<size;i++) {
        tick();
        data[i] = initial[i];
      }
      capacity = length = size;
    }
    const appendStart = append ? length : 0;
    position = appendStart;
    function seekPosition(value) {
      const next = nonnegative(value);
      if (next < appendStart) fail('IOException','Cannot seek before the append position.');
      return next;
    }
    function isOpen() { return open && !context.signal?.aborted; }
    function check() {
      if (!isOpen()) fail('ObjectDisposedException','Cannot access a closed stream.');
    }
    function checkWrite() {
      check();
      if (!writable) fail('NotSupportedException','Stream does not support writing.');
    }
    function checkRead() {
      check();
      if (!readable) fail('NotSupportedException','Stream does not support reading.');
    }
    function resize(size) {
      if (size === capacity) return;
      if (size < length) fail('ArgumentOutOfRangeException','Capacity is less than stream length.');
      if (!expandable) fail('NotSupportedException','Memory stream is not expandable.');
      const next = byteArray(bounded(size));
      for (let i=0;i<size;i++) {
        tick();
        next[i] = i < length ? readAt(data,i) : 0;
      }
      data = next;
      capacity = size;
    }
    function extend(end) {
      if (end > capacity) resize(Math.max(end,256,Math.min(limit,capacity*2)));
      // Gaps and re-exposed truncated bytes must always be zeroed.
      for (let i=length;i<end;i++) {
        tick();
        writeAt(data,origin+i,0);
      }
    }
    function snapshot(start,count) {
      const copy = byteArray(count);
      for (let i=0;i<count;i++) {
        tick();
        copy[i] = readAt(data,origin+start+i);
      }
      return copy;
    }
    function read(buffer,offset,count,type) {
      checkRead();
      const dest = bufferAccess(buffer,offset,count,type,true);
      const n = Math.max(0,Math.min(length-position,dest.count));
      // The supplied array may be this stream's own backing store.
      const copy = snapshot(position,n);
      for (let i=0;i<n;i++) dest.set(i,copy[i]);
      position += n;
      return n;
    }
    function write(buffer,offset,count,type) {
      checkWrite();
      const source = bufferAccess(buffer,offset,count,type,false);
      const end = bounded(position + source.count);
      const copy = new Uint8Array(source.count);
      for (let i=0;i<source.count;i++) {
        tick();
        copy[i] = source.get(i);
      }
      if (end > capacity) resize(Math.max(end,256,Math.min(limit,capacity*2)));
      extend(position);
      for (let i=0;i<copy.length;i++) writeAt(data,origin+position+i,copy[i]);
      position = end;
      length = Math.max(length,end);
      if (commit) dirty = true;
    }
    function flush() {
      if (!commit) return;
      check();
      if (!dirty) return;
      const bytes = Uint8Array.from(snapshot(0,length));
      dirty = false;
      try { commit(bytes); }
      catch (error) { dirty = true; throw error; }
    }
    function dispose() {
      if (!open) return;
      try { flush(); } finally { open = false; }
    }
    function transfer(target,start) {
      checkRead();
      const destination = getMemoryStream(target,context);
      if (!destination) throw new TypeError('Expected a local MemoryStream');
      destination.write(data,origin+Math.min(start,length),Math.max(0,length-start));
    }
    function copyTo(target,bufferSize = 81920) {
      if (!nonnegative(bufferSize)) fail('ArgumentOutOfRangeException','Invalid buffer size.');
      transfer(target,position);
      position = Math.max(position,length);
    }
    const typed = fn => withArgumentTypes((...args) => fn(...args),
      ([type],buffer,offset,count) => fn(buffer,offset,count,type));
    const result = Object.freeze({
      get CanRead() { return isOpen() && readable; },
      get CanWrite() { return isOpen() && writable; },
      get CanSeek() { return isOpen(); },
      get Capacity() { check(); return capacity; },
      set Capacity(size) { check(); resize(nonnegative(size)); },
      get Length() { check(); return length; },
      get Position() { check(); return position; },
      set Position(value) { check(); position = seekPosition(value); },
      Seek(offset,kind) {
        check();
        if (typeof offset === 'bigint') offset = Number(offset);
        if (!Number.isSafeInteger(offset)) fail('ArgumentOutOfRangeException','Invalid seek offset.');
        if (kind !== 0 && kind !== 1 && kind !== 2) fail('ArgumentException','Invalid seek origin.');
        const next = offset + (kind === 0 ? 0 : kind === 1 ? position : length);
        if (next < 0) fail('IOException','Cannot seek before the beginning of a stream.');
        position = seekPosition(next);
        // MemoryStream.Seek returns the absolute backing-buffer offset.
        return origin+position;
      },
      SetLength(size) {
        checkWrite();
        const end = seekPosition(size);
        extend(end);
        if (commit && length !== end) dirty = true;
        length = end;
        position = Math.min(end,position);
      },
      Read:typed(read),
      Write:typed(write),
      ReadAsync:asyncBuffer(read),
      WriteAsync:asyncBuffer(write),
      ReadByte() {
        checkRead();
        if (position >= length) return -1;
        const item = readAt(data,origin+position);
        position++;
        return item;
      },
      WriteByte(value) { write([byte(value)],0,1); },
      ToArray:() => snapshot(0,length),
      GetBuffer() {
        if (!exposable) fail('UnauthorizedAccessException','Memory stream buffer is not publicly visible.');
        return data;
      },
      WriteTo(target) { transfer(target,0); },
      CopyTo:copyTo,
      CopyToAsync(target,size,token) {
        if (arguments.length === 2 && typeof size !== 'number') [size,token] = [undefined,size];
        return runAsync(token,()=>copyTo(target,size));
      },
      Flush:flush,
      FlushAsync:token=>runAsync(token,flush),
      DisposeAsync:()=>runAsync(undefined,dispose),
      Dispose:dispose,
      Close:dispose,
    });
    streams.set(result,Object.freeze({
      owner:context,read,write,dispose,flush,
      get canRead() { return isOpen() && readable; },
      get canWrite() { return isOpen() && writable; },
      get position() { check(); return position; },
      set position(n) { result.Position = n; },
      get length() { check(); return length; },
    }));
    tag?.(result,'MemoryStream','System.IO.MemoryStream','Stream','System.IO.Stream',
      'IDisposable','System.IDisposable','IAsyncDisposable','System.IAsyncDisposable');
    return result;
  }

  // Both virtual file modes keep the backing buffer private.
  function fileStream(name,source) {
    const result = {Name:name};
    for (const key of Object.keys(source)) {
      if (['Capacity','GetBuffer','ToArray','WriteTo'].includes(key)) continue;
      Object.defineProperty(result,key,Object.getOwnPropertyDescriptor(source,key));
    }
    streams.set(result,streams.get(source));
    tag?.(result,'FileStream','System.IO.FileStream','Stream','System.IO.Stream',
      'IDisposable','System.IDisposable','IAsyncDisposable','System.IAsyncDisposable');
    return Object.freeze(result);
  }
  return {
    readOnlyFile:(name,bytes)=>fileStream(name,MemoryStream(bytes,false)),
    writableFile:(name,commit,initial,readable,append)=>fileStream(name,createStream([],commit,initial,readable,append)),
    classes:{MemoryStream}, globals:{SeekOrigin},
    member(value,key) {
      if (value === SeekOrigin && Object.hasOwn(SeekOrigin,key)) return {type:'SeekOrigin',get:()=>SeekOrigin[key]};
      if (!streams.has(value)) return;
      if (key === 'Length' || key === 'Position' || key === 'Capacity') {
        return {type:key === 'Capacity' ? 'int' : 'long',property:true,get:()=>value[key],
          set:key === 'Length' ? undefined : n => { value[key] = n; }};
      }
      if (key === 'Seek') return {result:'long',get:()=>value.Seek};
      if (key === 'ReadAsync' || key === 'WriteAsync') return {
        result:hints => (hints?.length >= 3 ? 'Task' : 'ValueTask') + (key === 'ReadAsync' ? '<int>' : ''),
        get:()=>value[key]
      };
      if (key === 'CopyToAsync' || key === 'FlushAsync' || key === 'DisposeAsync')
        return {result:key === 'DisposeAsync' ? 'ValueTask' : 'Task',get:()=>value[key]};
    }
  };
}
