import { Thrown, makeException } from '../runtime/errors.js';
import { listStates } from './sequence.js';

const limit = 1048576;
const ConsoleModifiers = Object.freeze({Alt:1,Shift:2,Control:4});
const ConsoleKey = {
  None:0,Backspace:8,Tab:9,Clear:12,Enter:13,Pause:19,Escape:27,Spacebar:32,PageUp:33,PageDown:34,
  End:35,Home:36,LeftArrow:37,UpArrow:38,RightArrow:39,DownArrow:40,Select:41,Print:42,Execute:43,
  PrintScreen:44,Insert:45,Delete:46,Help:47,LeftWindows:91,RightWindows:92,Applications:93,Sleep:95,
  Multiply:106,Add:107,Separator:108,Subtract:109,Decimal:110,Divide:111,
  BrowserBack:166,BrowserForward:167,BrowserRefresh:168,BrowserStop:169,BrowserSearch:170,
  BrowserFavorites:171,BrowserHome:172,VolumeMute:173,VolumeDown:174,VolumeUp:175,MediaNext:176,
  MediaPrevious:177,MediaStop:178,MediaPlay:179,LaunchMail:180,LaunchMediaSelect:181,LaunchApp1:182,
  LaunchApp2:183,Oem1:186,OemPlus:187,OemComma:188,OemMinus:189,OemPeriod:190,Oem2:191,Oem3:192,
  Oem4:219,Oem5:220,Oem6:221,Oem7:222,Oem8:223,Oem102:226,Process:229,Packet:231,Attention:246,
  CrSel:247,ExSel:248,EraseEndOfFile:249,Play:250,Zoom:251,NoName:252,Pa1:253,OemClear:254
};
for (let i=0;i<10;i++) { ConsoleKey['D'+i]=48+i; ConsoleKey['NumPad'+i]=96+i; }
for (let i=0;i<26;i++) ConsoleKey[String.fromCharCode(65+i)]=65+i;
for (let i=1;i<=24;i++) ConsoleKey['F'+i]=111+i;
Object.freeze(ConsoleKey);

function providerFailure() {
  return new Thrown(makeException('IOException','The console provider could not read input.'));
}

function destination([buffer,index,count],tick) {
  if (buffer==null) throw new Thrown(makeException('ArgumentNullException','Missing buffer',null,'buffer'));
  if (!Array.isArray(buffer) || listStates.has(buffer) || Object.hasOwn(buffer,Symbol.for('csharp.dimensions')))
    throw new TypeError('Expected a character array');
  const type = Object.getOwnPropertyDescriptor(buffer,Symbol.for('csharp.arrayType'));
  if (type && !['char[]','Char[]','System.Char[]'].includes(type.value))
    throw new TypeError('Expected a character array');
  for (const [name,n] of [['index',index],['count',count]]) {
    if (!Number.isSafeInteger(n) || n<0)
      throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid '+name,null,name));
  }
  if (index>buffer.length-count)
    throw new Thrown(makeException('ArgumentException','The destination range exceeds the buffer.'));
  if (count>limit) throw new RangeError('Console input limit exceeded');
  function writable(at) {
    if (!Object.getOwnPropertyDescriptor(buffer,at)?.writable)
      throw new TypeError('Expected writable character data');
  }
  // Validate before asking the provider for input. A caller can still
  // replace a slot while the read awaits more data, so recheck on write.
  for (let i=0;i<count;i++) {
    if (i%256===0) tick();
    writable(index+i);
  }
  return {
    count,
    set(i,ch) {
      writable(index+i);
      buffer[index+i] = ch;
    }
  };
}

function keyInfo(value) {
  if (!value || typeof value!=='object') throw new TypeError('Expected console key data');
  function field(name) {
    const descriptor = Object.getOwnPropertyDescriptor(value,name);
    if (descriptor && !Object.hasOwn(descriptor,'value')) throw new TypeError('Expected console key data');
    return descriptor?.value;
  }
  const key = field('key'), KeyChar = field('keyChar');
  if (typeof key!=='string' || key.length>32 || !Object.hasOwn(ConsoleKey,key) ||
      typeof KeyChar!=='string' || KeyChar.length!==1) throw new TypeError('Invalid console key');
  let Modifiers = 0;
  for (const [name,flag] of [['alt',1],['shift',2],['control',4]]) {
    const on = field(name);
    if (on!==undefined && typeof on!=='boolean') throw new TypeError('Invalid console key modifier');
    if (on) Modifiers |= flag;
  }
  return Object.freeze({Key:ConsoleKey[key],KeyChar,Modifiers});
}

export function consoleInput(runtime,output,newLine) {
  const {consoleProvider:provider,signal,registerCooperative,tick=()=>{}} = runtime;
  const input = provider?.read ?? provider?.readLine;
  const keys = new WeakSet();
  const pending = new WeakMap();
  const backlog = new Set();
  let chunk = '', cursor = 0, skipLF = false, eof = false, reading = false, queued = 0;
  function check(owner) {
    if (signal?.aborted || owner?.aborted) throw new Error('Instance disposed');
  }
  function request(fn,...args) {
    check();
    if (!fn) throw new Thrown(makeException('PlatformNotSupportedException','A console input provider is required.'));
    tick();
    try { return fn(...args); }
    catch { throw providerFailure(); }
  }
  if (provider) signal?.addEventListener('abort',()=>{
    chunk = '';
  },{once:true});

  // An entry owns its outstanding operations, while buffered text belongs
  // to the session. Share one abort listener across concurrent reads.
  function waitersFor(owner) {
    let waiters = owner && pending.get(owner);
    if (!waiters) {
      waiters = new Set();
      if (owner) {
        pending.set(owner,waiters);
        owner.addEventListener('abort',()=>{
          for (const reject of waiters) reject(new Error('Instance disposed'));
          waiters.clear();
        },{once:true});
      }
    }
    return waiters;
  }
  function wait(task,owner) {
    const waiters = waitersFor(owner);
    return new Promise((resolve,reject)=>{
      waiters.add(reject);
      try {
        Promise.prototype.then.call(task,value=>{
          if (waiters.delete(reject)) resolve(value);
        },()=>{
          if (waiters.delete(reject)) reject(providerFailure());
        });
      } catch {
        waiters.delete(reject);
        reject(providerFailure());
      }
      if (owner?.aborted && waiters.delete(reject)) reject(new Error('Instance disposed'));
    });
  }

  // All text operations share one UTF-16 cursor. Delay the LF check after
  // a trailing CR so an interactive line never blocks waiting for more input.
  function* text(mode,target,owner) {
    let result = '', empty = 0, written = 0;
    for (;;) {
      if (cursor===chunk.length) {
        if (eof && target) return written;
        if (eof) return mode==='Read' || mode==='Peek' ? -1 : mode==='ReadLine' && !result ? null : result;
        const reply = request(input,owner);
        const data = reply instanceof Promise ? yield reply : reply;
        check(owner);
        if (data===null) { eof=true; continue; }
        if (typeof data!=='string') throw new TypeError('Expected console input text or null');
        if (data.length>limit) throw new RangeError('Console input limit exceeded');
        if (!provider.read && /[\r\n]/.test(data)) throw new TypeError('Expected a line without a delimiter');
        chunk = provider.read ? data : data+newLine;
        cursor = 0;
        if (!chunk) {
          if (++empty>1024) throw new RangeError('Too many empty console chunks');
          continue;
        }
        empty = 0;
      }
      if (skipLF) {
        skipLF = false;
        if (chunk[cursor]==='\n') { cursor++; continue; }
      }
      if (mode==='Peek') return chunk.charCodeAt(cursor);
      if (mode==='Read') return chunk.charCodeAt(cursor++);
      if (target) {
        // Read returns buffered characters without waiting for another
        // provider call. ReadBlock keeps filling until the request or EOF.
        while (written<target.count && cursor<chunk.length) {
          tick();
          target.set(written,chunk[cursor]);
          written++;
          cursor++;
        }
        if (mode==='ReadBuffer' || written===target.count) return written;
        continue;
      }
      const start = cursor;
      while (cursor<chunk.length) {
        if ((cursor-start)%256===0) tick();
        if (mode==='ReadLine' && (chunk[cursor]==='\n' || chunk[cursor]==='\r')) break;
        cursor++;
      }
      if (result.length+cursor-start>limit) throw new RangeError('Console input limit exceeded');
      result += chunk.slice(start,cursor);
      if (cursor<chunk.length) {
        skipLF = chunk[cursor++]==='\r';
        return result;
      }
    }
  }

  function* key(owner,intercept=false) {
    if (typeof intercept!=='boolean') throw new TypeError('Expected boolean intercept');
    const reply = request(provider?.readKey,intercept,owner);
    const result = keyInfo(reply instanceof Promise ? yield reply : reply);
    check(owner);
    keys.add(result);
    runtime.tag?.(result,'ConsoleKeyInfo','System.ConsoleKeyInfo');
    return result;
  }

  function read(mode,cooperative,args) {
    const owner = runtime.entrySignal?.() ?? signal;
    check(owner);
    const isText = mode!=='ReadKey';
    const block = mode==='ReadBuffer' || mode==='ReadBlock';
    if (block ? args.length!==3 : args.length>(isText ? 0 : 1))
      throw new TypeError('Unsupported console read overload');
    const target = block ? destination(args,tick) : null;
    if (target?.count===0) return 0;
    if (queued>=256) throw new RangeError('Pending console input limit exceeded');
    const iterator = isText ? text(mode,target,owner) : key(owner,...args);
    const resume = runtime.capture?.() ?? (fn=>fn());
    function advance(reply) {
      const {value,done} = iterator.next(reply);
      if (done) return value;
      if (!cooperative) {
        Promise.prototype.then.call(value,undefined,()=>{});
        throw new TypeError('Asynchronous console input requires createAsync');
      }
      return wait(value,owner).then(data=>resume(()=>advance(data)));
    }
    // Serialize pending text reads so one chunk can satisfy multiple calls.
    // Keys are independent and never consume the buffered characters.
    let ownsCursor = false, result;
    if (isText && reading) {
      if (!cooperative) throw new TypeError('Console input is pending');
      // Remove canceled entries even when the head of the queue never
      // settles. A canceled waiter must not release another reader's turn.
      const waiters = waitersFor(owner);
      result = new Promise((resolve,reject)=>{
        function cancel(error) {
          backlog.delete(grant);
          reject(error);
        }
        function grant() {
          waiters.delete(cancel);
          ownsCursor = true;
          resolve();
        }
        waiters.add(cancel);
        backlog.add(grant);
      }).then(()=>{
        check(owner);
        return resume(()=>advance());
      });
    } else {
      result = advance();
      if (isText && result instanceof Promise) reading = ownsCursor = true;
    }
    if (!(result instanceof Promise)) return result;
    queued++;
    return result.finally(()=>{
      queued--;
      if (ownsCursor) {
        const next = backlog.values().next().value;
        if (next) {
          backlog.delete(next);
          next();
        } else reading = false;
      }
    });
  }
  const direct = mode=>(...args)=>read(mode,false,args);
  const cooperative = mode=>(...args)=>read(mode,true,args);
  const reader = enabled=>(...args)=>read(args.length?'ReadBuffer':'Read',enabled,args);
  const In = Object.freeze({
    Peek:direct('Peek'),Read:reader(false),ReadBlock:direct('ReadBlock'),
    ReadLine:direct('ReadLine'),ReadToEnd:direct('ReadToEnd'),
    ReadAsync:async (...args)=>read('ReadBuffer',true,args),
    ReadBlockAsync:async (...args)=>read('ReadBlock',true,args),
    ReadLineAsync:async (...args)=>read('ReadLine',true,args),
    ReadToEndAsync:async (...args)=>read('ReadToEnd',true,args)
  });
  const Console = Object.freeze({
    ...output,In,Read:direct('Read'),ReadLine:In.ReadLine,ReadKey:direct('ReadKey'),
    get KeyAvailable() {
      const value = request(provider?.keyAvailable);
      if (value instanceof Promise) Promise.prototype.then.call(value,undefined,()=>{});
      if (typeof value!=='boolean') throw new TypeError('Expected boolean key availability');
      return value;
    }
  });
  if (provider && registerCooperative) {
    for (const mode of ['Read','ReadLine','ReadKey']) registerCooperative(Console,mode,cooperative(mode));
    registerCooperative(In,'Read',reader(true));
    for (const mode of ['ReadBlock','ReadLine','Peek','ReadToEnd']) registerCooperative(In,mode,cooperative(mode));
  }
  runtime.registerEnum?.('System.ConsoleKey',ConsoleKey);
  runtime.registerEnum?.('System.ConsoleModifiers',ConsoleModifiers,true);
  runtime.tag?.(In,'TextReader','System.IO.TextReader');
  const keyTypes = {Key:'System.ConsoleKey',KeyChar:'char',Modifiers:'System.ConsoleModifiers'};
  return {
    globals:{Console,ConsoleKey,ConsoleModifiers},
    member(value,name) {
      if ((value===ConsoleKey || value===ConsoleModifiers) && Object.hasOwn(value,name))
        return {type:value===ConsoleKey?'System.ConsoleKey':'System.ConsoleModifiers',constant:true,get:()=>value[name]};
      if (keys.has(value) && Object.hasOwn(keyTypes,name)) return {type:keyTypes[name],get:()=>value[name]};
    }
  };
}
