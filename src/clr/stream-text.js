import { Thrown } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { spanAccess } from '../runtime/spans.js';
import { getMemoryStream } from './memory-stream.js';
import { encodings, encodingClasses, localEncoding } from './encoding.js';
import { registerTextReader, stringReader } from './string-reader.js';
import { format, typedComposite } from './system/strings.js';

const limit = 1048576;
const typed = fn=>withArgumentTypes((...args)=>fn([],...args),fn);
const fail = (Name,Message)=>{ throw new Thrown({Name,Message}); };

function validateSize(size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > limit)
    fail('ArgumentOutOfRangeException','Invalid buffer size.');
}

function open(context,value,write,size,leaveOpen) {
  if (value == null) fail('ArgumentNullException','Missing stream.');
  const stream = getMemoryStream(value,context);
  if (!stream) throw new TypeError('Expected a local MemoryStream');
  if (!(write ? stream.canWrite : stream.canRead))
    fail('ArgumentException',write ? 'Stream is not writable.' : 'Stream is not readable.');
  validateSize(size);
  if (typeof leaveOpen !== 'boolean') throw new TypeError('Expected leaveOpen flag');
  return stream;
}

function characters(tick,source,index=0,count) {
  const span = spanAccess(source);
  if (span && !/<(?:char|(?:System\.)?Char)>$/.test(span.type))
    throw new TypeError('Expected character span');
  const length = span?.length ?? source.length;
  if (!Number.isSafeInteger(index) || index<0) fail('ArgumentOutOfRangeException','Invalid index.');
  if (count === undefined) count = length-index;
  if (!Number.isSafeInteger(count) || count<0 || count>length-index)
    fail('ArgumentOutOfRangeException','Invalid character count.');
  if (count>limit) throw new RangeError('String limit');
  let result = '';
  for (let i=index;i<index+count;i++) {
    tick();
    const ch = span ? span.at(i).get() : Object.getOwnPropertyDescriptor(source,i)?.value;
    if (typeof ch !== 'string' || ch.length !== 1) throw new TypeError('Expected character data');
    result += ch;
  }
  return result;
}

export function streamText(context) {
  const {tick = ()=>{},tag} = context;
  const codecs = encodings(tick), defaults = encodingClasses(tick);
  const makeReader = stringReader(context);
  const newLine = context.environment?.newLine ?? '\n';
  function StreamWriter(base,encoding,size=1024,leaveOpen=false) {
    const stream = open(context,base,true,size,leaveOpen);
    const codec = encoding == null ? defaults.UTF8Encoding(false,true) : localEncoding(encoding,tick);
    return createWriter(base,stream,codec,size,leaveOpen,stream.position === 0);
  }
  // Path writers exist only inside an explicitly writable virtual tree.
  // All mutations use the same path checks, byte quotas and notifications
  // as File.WriteAllText and File.AppendAllText. The tree stores UTF-8 text
  // without a transport preamble, not writable arbitrary byte streams.
  function openVirtualWriter({File,Path},path,append=false,encoding,size=1024,...extra) {
    if (typeof append !== 'boolean' || extra.length) throw new TypeError('Expected path, append, encoding and buffer size');
    validateSize(size);
    if (encoding === null) fail('ArgumentNullException','Missing encoding.');
    const codec = encoding === undefined ? defaults.UTF8Encoding(false,true) : localEncoding(encoding,tick);
    if (codec.WebName !== 'utf-8') fail('NotSupportedException','Virtual text writers require UTF-8.');
    // Validate all options before creating or truncating the virtual file.
    if (append) File.AppendAllText(path,'');
    else File.WriteAllText(path,'');
    const name = Path.GetFullPath(path);
    let active = true;
    let position = append ? new TextEncoder().encode(File.ReadAllText(name)).length : 0;
    function check() {
      if (!active || context.signal?.aborted) fail('ObjectDisposedException','Closed virtual file stream.');
    }
    function dispose() { active = false; }
    const base = Object.freeze({
      Name:name, CanRead:false, CanSeek:false,
      get CanWrite() { return active && !context.signal?.aborted; },
      get Position() { check(); return position; },
      get Length() { check(); return position; },
      Flush:check, Dispose:dispose, Close:dispose
    });
    tag?.(base,'FileStream','System.IO.FileStream','Stream','System.IO.Stream','IDisposable','System.IDisposable');
    const stream = {
      dispose,
      write(bytes,offset,count) {
        check();
        File.AppendAllText(name,codec.GetString(bytes,offset,count));
        position += count;
      }
    };
    return createWriter(base,stream,codec,size,false,false);
  }
  function createWriter(base,stream,codec,size,leaveOpen,preamble) {
    let closed = false, autoFlush = false, line = newLine;
    let pending = '';
    function check() {
      if (closed) fail('ObjectDisposedException','Cannot write to a closed StreamWriter.');
    }
    function flush(final=true) {
      check();
      // Automatic flushing must not split a UTF-16 surrogate pair between writes.
      const end = !final && /[\ud800-\udbff]$/.test(pending) ? pending.length-1 : pending.length;
      const bytes = end ? codec.GetBytes(pending,0,end) : null;
      if (preamble) {
        const bom = codec.GetPreamble();
        if (bom.length) stream.write(bom,0,bom.length);
        preamble = false;
      }
      if (bytes) stream.write(bytes,0,bytes.length);
      pending = pending.slice(end);
        stream.flush?.();
    }
    function close() {
      if (closed) return;
      try { flush(); }
      finally {
        closed = true;
        if (!leaveOpen) stream.dispose();
      }
    }
    const output = (appendLine,async)=>typed((types,value,...args)=>{
      check();
      const content = Array.isArray(value) || spanAccess(value) ? characters(tick,value,...args)
        : args.length ? typedComposite(types,value,...args) : format(value,undefined,types[0]);
      const suffix = appendLine ? line : '';
      if (pending.length+content.length+suffix.length>limit) throw new RangeError('String limit');
      pending += content+suffix;
      if (autoFlush || pending.length>=Math.max(size,128)) flush(false);
      if (async) return Promise.resolve();
    });
    const writer = Object.freeze({
      BaseStream:base,Encoding:codec,
      get AutoFlush() { return autoFlush; },
      set AutoFlush(value) {
        check();
        if (typeof value !== 'boolean') throw new TypeError('Expected AutoFlush flag');
        autoFlush = value;
        if (value) flush(false);
      },
      get NewLine() { return line; },
      set NewLine(value) {
        if (value != null && typeof value !== 'string') throw new TypeError('Expected newline string');
        if (value?.length>limit) throw new RangeError('String limit');
        line = value ?? newLine;
      },
      Write:output(false,false),WriteLine:output(true,false),
      WriteAsync:output(false,true),WriteLineAsync:output(true,true),
      Flush:()=>flush(),FlushAsync:()=>Promise.resolve(flush()),
      Close:close,Dispose:close,DisposeAsync:()=>Promise.resolve(close())
    });
    tag?.(writer,'StreamWriter','System.IO.StreamWriter','TextWriter','System.IO.TextWriter','IDisposable','IAsyncDisposable');
    return writer;
  }
  function StreamReader(base,encoding,detect=true,size=1024,leaveOpen=false) {
    if (typeof encoding === 'boolean') { detect = encoding; encoding = undefined; }
    if (typeof detect !== 'boolean') throw new TypeError('Expected byte order detection flag');
    const stream = open(context,base,false,size,leaveOpen);
    let codec = encoding == null ? codecs.UTF8 : localEncoding(encoding,tick);
    let buffer, closed = false, first = true;
    function check() {
      if (closed) fail('ObjectDisposedException','Cannot read a closed StreamReader.');
    }
    function discard() {
      check();
      buffer?.Dispose();
      buffer = undefined;
    }
    function close() {
      if (closed) return;
      discard();
      closed = true;
      if (!leaveOpen) stream.dispose();
    }
    // Read ahead only on first access. Decode the bounded in-memory payload
    // together so a multibyte character or CRLF never straddles two decoders.
    function current() {
      check();
      if (buffer && (buffer.Peek() !== -1 || stream.position>=stream.length)) return buffer;
      const length = Math.max(0,stream.length-stream.position);
      if (length>limit) throw new RangeError('Stream decoding limit');
      const data = Array(length).fill(0);
      const count = stream.read(data,0,length);
      let offset = 0;
      if (first && count) {
        first = false;
        const starts = bom=>bom.length>0 && bom.length<=count && bom.every((b,i)=>data[i]===b);
        const selected = codec.GetPreamble();
        if (starts(selected)) offset = selected.length;
        else if (detect) {
          for (const candidate of [codecs.UTF8,codecs.Unicode,codecs.BigEndianUnicode]) {
            const bom = candidate.GetPreamble();
            if (!starts(bom)) continue;
            codec = candidate;
            offset = bom.length;
            break;
          }
        }
      }
      buffer = makeReader(codec.GetString(data,offset,count-offset));
      return buffer;
    }
    const forward = name=>typed((types,...args)=>{
      if (spanAccess(args[0],types[0])?.type.startsWith('ReadOnlySpan'))
        throw new TypeError('Expected a writable character span');
      return current()[name](...args);
    });
    const reader = Object.freeze({
      BaseStream:base,get CurrentEncoding() { return codec; },
      get EndOfStream() { return current().Peek() === -1; },
      Peek:forward('Peek'),Read:forward('Read'),ReadBlock:forward('ReadBlock'),
      ReadLine:forward('ReadLine'),ReadToEnd:forward('ReadToEnd'),
      ReadAsync:forward('ReadAsync'),ReadBlockAsync:forward('ReadBlockAsync'),
      ReadLineAsync:forward('ReadLineAsync'),ReadToEndAsync:forward('ReadToEndAsync'),
      DiscardBufferedData:discard,Close:close,Dispose:close
    });
    registerTextReader(reader,context,reader.ReadToEnd);
    tag?.(reader,'StreamReader','System.IO.StreamReader','TextReader','System.IO.TextReader','IDisposable');
    return reader;
  }
  return {classes:{StreamWriter,StreamReader},openVirtualWriter};
}
