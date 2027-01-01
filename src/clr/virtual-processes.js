import { TimeSpan } from './system/dates.js';
import { Thrown, makeException } from '../runtime/errors.js';

const ProcessWindowStyle = Object.freeze({Normal:0,Hidden:1,Minimized:2,Maximized:3});
const defaults = {
  FileName:'', Arguments:'', WorkingDirectory:'', Verb:'', UseShellExecute:false,
  CreateNoWindow:false, RedirectStandardOutput:false, RedirectStandardError:false,
  RedirectStandardInput:false, WindowStyle:0
};
const fields = Object.keys(defaults);
function fail(type,message) { throw new Thrown(makeException(type,message)); }
function invalid(message) { fail('InvalidOperationException',message); }
function unavailable(key) { fail('PlatformNotSupportedException','Unavailable without virtualProcesses.'+key); }
function text(value) {
  if (typeof value !== 'string' || value.length>1048576) throw new TypeError('Expected bounded process text');
  return value;
}
function data(object,key,fallback) {
  if (!object || typeof object!=='object') throw new TypeError('Expected virtual process data');
  const field = Object.getOwnPropertyDescriptor(object,key);
  if (!field) return fallback;
  if (!Object.hasOwn(field,'value')) throw new TypeError('Expected process data without accessors');
  return field.value;
}
function integer(value,min=0,max=Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value<min || value>max) throw new TypeError('Invalid process number');
  return value;
}
function snapshot(value) {
  return {
    id:integer(data(value,'id'),0,2147483647),name:text(data(value,'processName')),
    memory:data(value,'workingSet64'),cpu:data(value,'totalProcessorMilliseconds')
  };
}

// Only scalar copies cross this boundary. No shell, file or environment access.
export function virtualProcessTypes({virtualProcesses:host,tag,tick,registerEnum}) {
  const infos = new WeakSet();
  registerEnum?.('System.Diagnostics.ProcessWindowStyle',ProcessWindowStyle);
  function info(fileName='',args='') {
    const values = {...defaults}, result = {};
    for (const key of fields) Object.defineProperty(result,key,{
      enumerable:true,get:()=>values[key],
      set(value) {
        if (typeof defaults[key]==='string') value = text(value ?? '');
        else if (key==='WindowStyle') integer(value,0,3);
        else if (typeof value!=='boolean') throw new TypeError('Expected boolean for '+key);
        values[key]=value;
      }
    });
    result.FileName = fileName;
    result.Arguments = args;
    infos.add(result);
    tag?.(result,'ProcessStartInfo','System.Diagnostics.ProcessStartInfo');
    return Object.freeze(result);
  }
  function reader(content) {
    let position = 0, closed = false;
    function check() { if (closed) fail('ObjectDisposedException','Process stream closed'); }
    const stream = Object.freeze({
      get EndOfStream(){ check(); return position===content.length; },
      ReadToEnd(){ check(); const rest=content.slice(position); position=content.length; return rest; },
      ReadLine(){
        check();
        if (position===content.length) return null;
        const start = position;
        while (position<content.length && content[position]!=='\r' && content[position]!=='\n') position++;
        const line = content.slice(start,position);
        if (content[position]==='\r') position++;
        if (content[position]==='\n') position++;
        return line;
      },
      Close(){ closed=true; }, Dispose(){ closed=true; }
    });
    tag?.(stream,'StreamReader','System.IO.StreamReader','IDisposable','System.IDisposable');
    return stream;
  }
  function process(view,live=false) {
    let settings, state=view, disposed=false;
    function check() { if (disposed) fail('ObjectDisposedException','Process disposed'); }
    function attached() {
      check();
      if (!state) invalid('No process is associated with this object');
      return state;
    }
    function metric(key) {
      const current = attached();
      const sample = live ? snapshot(host.current()) : current;
      if (sample.id!==current.id) invalid('Current process identity changed');
      return integer(sample[key] ?? unavailable(key));
    }
    function close() { state=undefined; live=false; }
    function start() {
      check();
      if (!host?.start) unavailable('start');
      const config = result.StartInfo;
      if (!config.FileName) invalid('Missing process file name');
      if (config.RedirectStandardInput) unavailable('standardInput');
      if (config.UseShellExecute && (config.RedirectStandardOutput || config.RedirectStandardError))
        invalid('Shell execution conflicts with stream redirection');
      const request = Object.freeze(Object.fromEntries(fields.map(key=>[key[0].toLowerCase()+key.slice(1),config[key]])));
      close();
      const response = host.start(request);
      if (response===null) return false;
      const exit = integer(data(response,'exitCode'),-2147483648,2147483647);
      state = {exit,
        output:request.redirectStandardOutput ? reader(text(data(response,'stdout',''))) : null,
        error:request.redirectStandardError ? reader(text(data(response,'stderr',''))) : null};
      return true;
    }
    const result = Object.freeze({
      get StartInfo(){ check(); return settings ??= info(); },
      set StartInfo(value){
        check();
        if (!infos.has(value)) throw new TypeError('Expected a local ProcessStartInfo');
        settings=value;
      },
      Start:start, Close:close, Dispose(){ close(); disposed=true; },
      get StandardOutput(){ return attached().output ?? invalid('Standard output is not redirected'); },
      get StandardError(){ return attached().error ?? invalid('Standard error is not redirected'); },
      get HasExited(){ return attached().exit!==undefined; },
      get ExitCode(){ return attached().exit ?? invalid('Process has not exited'); },
      get Id(){ return attached().id ?? unavailable('id'); },
      get ProcessName(){ return attached().name ?? unavailable('processName'); },
      get WorkingSet64(){ return metric('memory'); },
      get TotalProcessorTime(){ return TimeSpan.FromTicks(BigInt(metric('cpu'))*10000n); },
      WaitForExit(timeout){
        if (timeout!==undefined) integer(timeout,-1,2147483647);
        if (!result.HasExited) unavailable('wait');
        if (timeout!==undefined) return true;
      }
    });
    tag?.(result,'Process','System.Diagnostics.Process','IDisposable','System.IDisposable');
    return result;
  }
  const Process = Object.freeze({
    Start(value,args){
      const item=process();
      item.StartInfo=typeof value==='string' ? info(value,args) : value;
      return item.Start() ? item : null;
    },
    GetCurrentProcess(){
      if (!host?.current) unavailable('current');
      return process(snapshot(host.current()),true);
    },
    GetProcesses(){
      if (!host?.list) unavailable('list');
      const values=host.list();
      if (!Array.isArray(values) || values.length>4096) throw new TypeError('Expected at most 4096 processes');
      const result=[];
      for (let i=0;i<values.length;i++) { tick(); result.push(process(snapshot(data(values,i)))); }
      return result;
    }
  });
  return {globals:{Process,ProcessWindowStyle},classes:{Process:()=>process(),ProcessStartInfo:info}};
}
