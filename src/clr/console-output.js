import {Thrown,makeException} from '../runtime/errors.js';
import {withArgumentTypes} from '../runtime/host.js';
import {format,typedComposite} from './system/strings.js';
import {listStates} from './sequence.js';

const charArrays = new Set(['char[]','Char[]','System.Char[]']);
const arrayType = Symbol.for('csharp.arrayType');
const limit = 1048576;

function characters(buffer,args,tick) {
  if (args.length && args.length!==2) throw new TypeError('Expected an index and count');
  if (buffer==null) {
    if (!args.length) return '';
    throw new Thrown(makeException('ArgumentNullException','Missing buffer',null,'buffer'));
  }
  if (!Array.isArray(buffer) || listStates.has(buffer) || Object.hasOwn(buffer,Symbol.for('csharp.dimensions')))
    throw new TypeError('Expected a character array');
  const length = Object.getOwnPropertyDescriptor(buffer,'length').value;
  const [index,count] = args.length ? args : [0,length];
  for (const [name,n] of [['index',index],['count',count]]) {
    if (!Number.isSafeInteger(n) || n<0)
      throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid '+name,null,name));
  }
  if (index>length-count)
    throw new Thrown(makeException('ArgumentException','The source range exceeds the buffer.'));
  if (count>limit) throw new RangeError('Console output limit exceeded');
  let text = '';
  for (let i=index;i<index+count;i++) {
    tick();
    const ch = Object.getOwnPropertyDescriptor(buffer,i)?.value;
    if (typeof ch!=='string' || ch.length!==1) throw new TypeError('Expected character data');
    text += ch;
  }
  return text;
}

export function consoleOutput(runtime,newLine) {
  const {write,writeError,tick=()=>{},formatValue=format} = runtime;
  const completed = ()=>runtime.completedTask ? runtime.completedTask() : Promise.resolve();
  function render(types,value,args) {
    // Choose the character overload from declared types, never by sampling
    // elements. A char[] passed as object uses Object.ToString instead.
    const declared = types[0]?.replace(/\?$/,'');
    const actual = Array.isArray(value) ? Object.getOwnPropertyDescriptor(value,arrayType)?.value : undefined;
    const type = !declared || declared==='var' || declared==='dynamic' ? actual : declared;
    if (charArrays.has(type)) {
      if (actual!==undefined && !charArrays.has(actual)) throw new TypeError('Expected a character array');
      return characters(value,args,tick);
    }
    if (args.length) return typedComposite(types,value,...args);
    if (Array.isArray(value) && runtime.describe) {
      const name = actual ?? declared;
      if (typeof name==='string' && name.endsWith(']')) return runtime.describe(name).FullName;
    }
    return formatValue(value);
  }
  function output(sink,suffix,async=false) {
    function writeTyped(types,value,...args) {
      const text = render(types,value,args);
      if (text.length+suffix.length>limit) throw new RangeError('Console output limit exceeded');
      sink(text+suffix);
      if (async) return completed();
    }
    return withArgumentTypes((...args)=>writeTyped([],...args),writeTyped);
  }
  function writer(sink) {
    const result = Object.freeze({
      Write:output(sink,''),WriteLine:output(sink,newLine),
      WriteAsync:output(sink,'',true),WriteLineAsync:output(sink,newLine,true),
      Flush() {},FlushAsync:completed
    });
    runtime.tag?.(result,'TextWriter','System.IO.TextWriter');
    return result;
  }
  const Out = writer(write ?? (text=>console.log(text.replace(/\r?\n$/,''))));
  const errorWriter = writer(writeError ?? write ?? (text=>console.error(text.replace(/\r?\n$/,''))));
  return {Write:Out.Write,WriteLine:Out.WriteLine,Out,Error:errorWriter};
}
