import { CSharpInterpreter, parse } from '../src/runtime.js';

const outputLimit = 32 * 1024;
const echoPrefix = 'http://demo.invalid/echo/';

// A single in-memory peer for the playground example. No external socket.
async function echoPeer(endpoint) {
  const peer = await endpoint.openWebSocket({url:echoPrefix+'inbox'});
  peer.send('hello from the browser');
  const reply = await peer.receive();
  if (reply.type !== 'close') peer.send(reply.body,reply.type);
  peer.close(1000,'receipt confirmed');
}

function entryPoint(source) {
  const { classes } = parse(source);
  for (const name of ['Main','Run']) {
    const matches = [];
    for (const type of classes) {
      for (const method of type.methods) {
        if (method.name !== name || !method.body) continue;
        const params = method.parameters;
        if (params.length && (params.length !== 1 || !/^(?:string|(?:System\.)?String)\[\]\??$/.test(params[0].type)))
          continue;
        const className = [type.namespace,type.declaringType,type.name].filter(Boolean).join('.');
        matches.push({className,name,args:params.length ? [[]] : []});
      }
    }
    if (matches.length > 1) throw new Error('More than one ' + name + ' entry point. Keep one to run.');
    if (matches.length) return matches[0];
  }
  throw new Error('Add top-level statements or a Main or Run method with no parameters or a string[] argument.');
}

self.onmessage = async ({data:source}) => {
  const start = performance.now();
  let instance, buffer = '', count = 0, timer, inputTime = 0;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (buffer) self.postMessage({kind:'output',text:buffer});
    buffer = '';
  }
  function write(text) {
    buffer += text.slice(0,outputLimit - count);
    count += text.length;
    if (count > outputLimit) throw new RangeError('Console output exceeded 32,768 characters.');
    if (buffer.length >= 1024) flush();
    else timer ??= setTimeout(flush,30);
  }
  async function readLine(signal) {
    // Send the prompt before waiting. A dedicated reply port keeps input
    // separate from the worker's source-code message.
    signal.throwIfAborted();
    flush();
    const {port1,port2} = new MessageChannel();
    const waiting = performance.now();
    let abort;
    try {
      const line = await new Promise((resolve,reject)=>{
        abort = ()=>reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
        port1.onmessage = event=>resolve(event.data);
        self.postMessage({kind:'input'},[port2]);
      });
      write((line ?? '')+'\n');
      return line;
    } finally {
      inputTime += performance.now()-waiting;
      signal.removeEventListener('abort',abort);
      port1.close();
    }
  }
  try {
    const {className,name,args} = entryPoint(source);
    const engine = new CSharpInterpreter({providers:{console:{write,readLine}},
      diagnostics:true, cooperativeSleep:true, globals:{args:[]},
      // Each run gets an empty, disposable in-memory tree. No browser storage.
      virtualFiles:[],virtualWritable:true,
      virtualHttpListener(endpoint) {
        if (!endpoint.prefixes.includes(echoPrefix)) throw new Error('Unsupported playground prefix');
        echoPeer(endpoint).catch(()=>{}); // The user can stop or edit an in-flight example.
      }});
    instance = await engine.createAsync(source,className);
    const result = await instance.invoke(name,...args);
    if (['string','number','boolean'].includes(typeof result))
      write((count ? '\n' : '') + 'Returned ' + String(result) + '\n');
    flush();
    self.postMessage({kind:'done',ms:Math.max(1,Math.round(performance.now()-start-inputTime))});
  } catch (error) {
    flush();
    const message = (error instanceof Error ? error.message : 'Execution failed').slice(0,1024);
    const offset = error instanceof SyntaxError && / at offset (\d+)$/.exec(message);
    const location = error instanceof Error ? error.location : undefined;
    const label = location?.sourcePath ?? error?.path;
    const path = Array.isArray(source) && source.some(file=>file.path === label) ? label : undefined;
    self.postMessage({kind:'error',message,path,location,offset:offset ? Number(offset[1]) : null});
  } finally {
    instance?.dispose();
  }
};
