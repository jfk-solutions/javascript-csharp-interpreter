import { Thrown,makeException } from '../runtime/errors.js';
import { TimeSpan } from './system/dates.js';
import { format, typedComposite } from './system/strings.js';
import { withArgumentTypes } from '../runtime/host.js';
import { virtualProcessTypes } from './virtual-processes.js';

export function diagnostics(context = {}) {
  const { tag, now = () => performance.now(), environment, tick = ()=>{}, write, writeError } = context;
  // A monotonic clock avoids changes to wall-clock time while measuring an
  // interval. Store complete 100 ns units so elapsed and TimeSpan stay aligned.
  const timestamp = () => Math.floor(now() * 10000);

  function create() {
    let started = null, accumulated = 0;
    const elapsed = () => accumulated + (started === null ? 0 : timestamp() - started);
    const stopwatch = Object.freeze({
      get Elapsed() { return TimeSpan.FromTicks(elapsed()); },
      get ElapsedMilliseconds() { return Math.trunc(elapsed() / 10000); },
      get IsRunning() { return started !== null; },
      Start() { started ??= timestamp(); },
      Stop() {
        accumulated = elapsed();
        started = null;
      },
      Restart() {
        accumulated = 0;
        started = timestamp();
      },
      Reset() {
        accumulated = 0;
        started = null;
      },
    });
    tag?.(stopwatch, 'Stopwatch', 'System.Diagnostics.Stopwatch');
    return stopwatch;
  }

  const Stopwatch = Object.freeze({
    StartNew() {
      const result = create();
      result.Start();
      return result;
    },
  });
  // Keep the original Debug.WriteLine fallback. New sinks are opt-in.
  const debugLine = write ?? (text => console.debug(text.replace(/\r?\n$/, '')));
  const error = writeError ?? write;
  const newline = environment?.newLine ?? '\n';
  const typed = fn=>withArgumentTypes((...args)=>fn([],...args),fn);
  function emit(sink,text,line=true) {
    const output = line ? text + newline : text;
    if (output.length>1048576) throw new RangeError('Diagnostic string limit');
    sink?.(output);
  }
  function message(types,pattern,...args) {
    if (!args.length) return format(pattern,undefined,types[0]);
    if (typeof pattern!=='string') throw new TypeError('Expected a diagnostic format string');
    // Explicit params arrays might have been supplied by a host. Never let
    // formatting a placeholder implicitly invoke an array accessor.
    if (args.length===1 && Array.isArray(args[0])) {
      const source = args[0], values = [];
      if (source.length>100000) throw new RangeError('Diagnostic argument limit');
      for (let i=0;i<source.length;i++) {
        tick();
        const item = Object.getOwnPropertyDescriptor(source,i);
        if (!item || !Object.hasOwn(item,'value')) throw new TypeError('Expected diagnostic argument data');
        values.push(item.value);
      }
      args[0] = values;
    }
    return typedComposite(types,pattern,...args);
  }
  function writeMessage(types,line,value,category,sink=write) {
    if (category!=null && typeof category!=='string') throw new TypeError('Expected a category string');
    const prefix = category==null ? '' : category + ': ';
    emit(sink,prefix + format(value,undefined,types[0]),line);
  }
  function condition(value) {
    if (typeof value !== 'boolean') throw new TypeError('Expected a diagnostic condition');
    return value;
  }
  function fail(text,detail) {
    const reason = format(text) || 'Assertion failed.';
    emit(error,'Fail: '+reason+(detail==null ? '' : ' '+format(detail)));
  }
  const common = {
    Write:typed((types,value,category)=>writeMessage(types,false,value,category)),
    WriteLine:typed((types,value,category)=>writeMessage(types,true,value,category)),
    WriteIf:typed((types,test,value,category)=>{
      if (condition(test)) writeMessage(types.slice(1),false,value,category);
    }),
    WriteLineIf:typed((types,test,value,category)=>{
      if (condition(test)) writeMessage(types.slice(1),true,value,category);
    }),
    Fail:fail,
    Assert:typed((types,test,text,detail,...args)=>{
      if (!condition(test)) fail(text,args.length ? message(types.slice(2),detail,...args) : detail);
    }),
    Flush() {} // Every write is delivered synchronously.
  };
  const Debug = Object.freeze({
    ...common,
    Print:typed((types,...args)=>emit(write,message(types,...args))),
    WriteLine:typed((types,value,...args)=>{
      // A second string selects WriteLine(message, category).
      if (!args.length || args.length===1 && (args[0]==null || typeof args[0]==='string'))
        writeMessage(types,true,value,args[0],debugLine);
      else emit(debugLine,message(types,value,...args));
    })
  });
  const trace = (sink,level)=>typed((types,...args)=>emit(sink,level+': '+message(types,...args)));
  const Trace = Object.freeze({
    ...common,
    TraceInformation:trace(write,'Information'),
    TraceWarning:trace(error,'Warning'),
    TraceError:trace(error,'Error')
  });
  const processes = virtualProcessTypes(context);
  const FileVersionInfo = Object.freeze({
    GetVersionInfo(path) {
      if (path == null) throw new Thrown(makeException('ArgumentNullException','Missing file name',null,'fileName'));
      const info = context.scriptAssembly;
      if (!info || path !== info.location)
        throw new Thrown(makeException('FileNotFoundException','No version metadata for this virtual file.'));
      const literal = pattern=>context.assemblyAttributes?.find(a=>a.target === 'assembly' &&
        pattern.test(a.name) && a.args[0]?.kind === 'literal' && typeof a.args[0].value === 'string')?.args[0].value;
      const FileVersion = info.fileVersion ?? literal(/^(System\.Reflection\.)?AssemblyFileVersion(Attribute)?$/)
        ?? literal(/^(System\.Reflection\.)?AssemblyVersion(Attribute)?$/) ?? null;
      const ProductVersion = info.productVersion ?? literal(/^(System\.Reflection\.)?AssemblyInformationalVersion(Attribute)?$/) ?? FileVersion;
      const value = Object.freeze({FileName:path,FileVersion,ProductVersion});
      tag?.(value,'FileVersionInfo','System.Diagnostics.FileVersionInfo');
      return value;
    }
  });
  return { globals: { Stopwatch, Debug, Trace, FileVersionInfo, ...processes.globals }, classes: { Stopwatch: create, ...processes.classes } };
}
