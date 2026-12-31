import { Thrown, makeException } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { spanAccess } from '../runtime/spans.js';

const arrayType = Symbol.for('csharp.arrayType');
const readers = new WeakMap();

// Register the actual implementation, never discover a ReadToEnd method
// on an arbitrary argument. A reader stays tied to its creating interpreter.
export function registerTextReader(value,context,readToEnd) {
  readers.set(value,{context,readToEnd});
}

export function readLocalText(value,context) {
  const reader = readers.get(value);
  if (reader && reader.context === context) return reader.readToEnd();
}

const missing = name => {
  throw new Thrown(makeException('ArgumentNullException','Missing '+name,null,name));
};

function destination([hint],buffer,index,count) {
  if (buffer == null) missing('buffer');
  const span = spanAccess(buffer,hint);
  if (span) {
    if (!/^Span<(?:char|(?:System\.)?Char)>$/.test(span.type) || index !== undefined || count !== undefined)
      throw new TypeError('Expected a writable character span');
    return {length:span.length,set:(i,ch)=>span.at(i).set(ch)};
  }
  if (!Array.isArray(buffer)) throw new TypeError('Expected a character array');
  const element = Object.getOwnPropertyDescriptor(buffer,arrayType)?.value;
  if (element !== undefined && !['char[]','Char[]','System.Char[]'].includes(element))
    throw new TypeError('Expected a character array');
  if (index === undefined && count === undefined) {
    index = 0;
    count = buffer.length;
  }
  for (const [name,n] of [['index',index],['count',count]]) {
    if (!Number.isSafeInteger(n) || n < 0)
      throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid '+name,null,name));
  }
  if (index > buffer.length-count)
    throw new Thrown(makeException('ArgumentException','The destination range exceeds the buffer.'));
  return {
    length:count,
    set(i,ch) {
      // Avoid invoking setters or following prototypes on host-supplied arrays.
      if (!Object.getOwnPropertyDescriptor(buffer,index+i)?.writable)
        throw new TypeError('Expected writable character data');
      buffer[index+i] = ch;
    }
  };
}

export function stringReader(context) {
  const {tick = ()=>{},tag} = context;
  return text=>{
    if (text == null) missing('s');
    if (typeof text !== 'string') throw new TypeError('Expected a string');
    if (text.length > 1048576) throw new RangeError('String limit');
    let position = 0;
    function check() {
      if (text === null) throw new Thrown(makeException('ObjectDisposedException','Cannot read a closed StringReader.'));
    }
    function close() { text = null; }
    function peek() {
      check();
      return position < text.length ? text.charCodeAt(position) : -1;
    }
    function block(types,...args) {
      check();
      if (args.length !== 1 && args.length !== 3) throw new TypeError('Expected a buffer or buffer, index and count');
      const target = destination(types,...args);
      const length = Math.min(target.length,text.length-position);
      for (let i=0;i<length;i++) {
        tick();
        target.set(i,text[position+i]);
      }
      position += length;
      return length;
    }
    function read(types,...args) {
      if (args.length) return block(types,...args);
      const result = peek();
      if (result !== -1) position++;
      return result;
    }
    // Both indexing and slicing are in UTF-16 code units, including isolated surrogates.
    function line() {
      check();
      if (position === text.length) return null;
      const start = position;
      while (position < text.length) {
        tick();
        const ch = text[position++];
        if (ch === '\r' || ch === '\n') {
          const end = position-1;
          if (ch === '\r' && text[position] === '\n') position++;
          return text.slice(start,end);
        }
      }
      return text.slice(start);
    }
    function rest() {
      check();
      const start = position;
      while (position < text.length) { tick(); position++; }
      return text.slice(start);
    }
    const typed = fn=>withArgumentTypes((...args)=>fn([],...args),fn);
    const asyncBlock = typed((types,...args)=>Promise.resolve(block(types,...args)));
    const asyncText = fn=>(...args)=>{
      if (args.length) throw new TypeError('CancellationToken overload unavailable');
      return Promise.resolve(fn());
    };
    const reader = Object.freeze({
      Peek:peek,Read:typed(read),ReadBlock:typed(block),ReadLine:line,ReadToEnd:rest,
      ReadAsync:asyncBlock,ReadBlockAsync:asyncBlock,ReadLineAsync:asyncText(line),ReadToEndAsync:asyncText(rest),
      Close:close,Dispose:close
    });
    registerTextReader(reader,context,rest);
    tag?.(reader,'StringReader','System.IO.StringReader','TextReader','System.IO.TextReader','IDisposable','System.IDisposable');
    return reader;
  };
}
