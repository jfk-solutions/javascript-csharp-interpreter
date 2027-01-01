import { AddressFamily, addressText } from './ip-address.js';
import { bufferAccess } from './memory-stream.js';
import { Thrown, makeException } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { bindPeer,closePeer,tcpOperations } from './tcp-operations.js';

const limit = 1048576;
function fail(name,message) { throw new Thrown(makeException(name,message)); }
function invalid(message) { fail('InvalidOperationException',message); }
function unsupported(message) { fail('PlatformNotSupportedException',message); }
function timeout(value,stream=false) {
  if (!Number.isInteger(value) || value < -1 || value>2147483647 || (stream && !value))
    fail('ArgumentOutOfRangeException','Invalid timeout');
  return stream ? value : Math.max(0,value);
}
function ownValue(object,key) {
  const descriptor = Object.getOwnPropertyDescriptor(object,key);
  if (!descriptor) return;
  if (!Object.hasOwn(descriptor,'value')) throw new TypeError('Expected virtual TCP data');
  return descriptor.value;
}

// The virtual endpoint is an opaque key. Only an explicit provider can
// establish an asynchronous connection outside that virtual transport.
// Both directions copy byte values so neither side can retain the other's array.
export function sockets(runtime) {
  const {virtualTcp,tcpProvider,tag,tick,registerEnum}=runtime;
  registerEnum('System.Net.Sockets.AddressFamily',AddressFamily);
  const clients = new Set(), pending = new WeakMap();
  const streams = new WeakSet(), instances = new WeakSet();
  let total = 0;
  function create(...args) {
    const owner=runtime.entrySignal?.() ?? runtime.signal;
    let stream, disposed=false, readTimeout=0, writeTimeout=0, noDelay=false;
    let queue=[], head=0, position=0, available=0, respond;
    let remote;
    const operations=tcpProvider && tcpOperations(runtime,owner);
    function check() { if (disposed || owner?.aborted) fail('ObjectDisposedException','TCP client closed'); }
    // Keep an entry alive only for clients with a connection or a pending
    // attempt. Failed attempts can be retried without retaining listeners.
    function track() {
      clients.add(close);
      owner?.addEventListener('abort',close,{once:true});
    }
    function untrack() {
      clients.delete(close);
      owner?.removeEventListener('abort',close);
    }
    function close() {
      if (disposed) return;
      disposed=true;
      untrack();
      total-=available;
      available=0;
      queue=[];
      respond=undefined;
      stream=undefined;
      operations?.close();
      closePeer(remote);
      remote=undefined;
    }
    function receive(bytes) {
      if (bytes===undefined) return;
      check();
      if (!(bytes instanceof Uint8Array || Array.isArray(bytes))) throw new TypeError('Expected a TCP byte response');
      const source=bufferAccess(bytes);
      if (source.count>limit-total || queue.length-head>=4096) throw new RangeError('Virtual TCP response limit');
      if (!source.count) return;
      const copy=new Uint8Array(source.count);
      for (let i=0;i<copy.length;i++) { tick(); copy[i]=source.get(i); }
      queue.push(copy);
      available+=copy.length;
      total+=copy.length;
    }
    function read(buffer,offset,count,type) {
      check();
      if (remote) unsupported('Use ReadAsync for an asynchronous TCP provider');
      const dest=bufferAccess(buffer,offset,count,type,true);
      const n=Math.min(dest.count,available);
      let chunk=head, index=position;
      for (let i=0;i<n;i++) {
        tick();
        dest.set(i,queue[chunk][index++]);
        if (index===queue[chunk].length) { chunk++; index=0; }
      }
      while (head<chunk) queue[head++]=null;
      position=index;
      available-=n;
      total-=n;
      if (!available || head>=64 && head*2>=queue.length) { queue=queue.slice(head); head=0; }
      return n;
    }
    function write(buffer,offset,count,type) {
      check();
      if (remote) unsupported('Use WriteAsync for an asynchronous TCP provider');
      const source=bufferAccess(buffer,offset,count,type,false);
      if (source.count>limit) throw new RangeError('Virtual TCP write limit');
      if (!source.count) return;
      if (!respond) unsupported('Virtual TCP peer does not accept writes');
      const copy=new Uint8Array(source.count);
      for (let i=0;i<copy.length;i++) { tick(); copy[i]=source.get(i); }
      receive(respond(copy));
    }
    const typed = fn=>withArgumentTypes(fn,([type],buf,offset,count)=>fn(buf,offset,count,type));
    function endpoint(host,port) {
      check();
      if (clients.has(close)) invalid('TCP client already connected or connecting');
      if (typeof host!=='string') host=addressText(host);
      if (!host || host.length>1024 || /[\0\r\n]/.test(host)) fail('ArgumentException','Invalid virtual host');
      if (!Number.isInteger(port) || port<0 || port>65535) fail('ArgumentOutOfRangeException','Invalid port');
      if (clients.size>=128) throw new RangeError('Virtual TCP client limit');
      return {host,port};
    }
    function connect(host,port) {
      if (!virtualTcp) unsupported('TcpClient requires virtualTcp or ConnectAsync with a TCP provider');
      const peer=virtualTcp(Object.freeze(endpoint(host,port)));
      check();
      if (stream) invalid('TCP client already connected');
      if (clients.size>=128) throw new RangeError('Virtual TCP client limit');
      if (peer===null) fail('SocketException','Virtual connection refused');
      if (!peer || typeof peer!=='object' || peer instanceof Promise) throw new TypeError('Expected a synchronous virtual TCP peer');
      const handler=ownValue(peer,'write');
      if (handler!==undefined && typeof handler!=='function') throw new TypeError('Expected virtual TCP write callback');
      receive(ownValue(peer,'initial'));
      respond=handler;
      track();
      attach();
    }
    function task(token,work) {
      if (token!=null && !runtime.cancellationError) throw new TypeError('Expected CancellationToken');
      let reason=token!=null && runtime.cancellationError(token),result;
      if (!reason) {
        try { result=work(); }
        catch (error) {
          if (!(error instanceof Thrown)) throw error;
          reason=error;
        }
      }
      if (result instanceof Promise) return result;
      if (runtime.completedTask) return runtime.completedTask(result,reason);
      if (!reason) return Promise.resolve(result);
      const rejected=Promise.reject(reason);
      rejected.catch(()=>{});
      return rejected;
    }
    function connectAsync(host,port,token) {
      return task(token,()=>{
        if (!tcpProvider) return connect(host,port);
        const address=endpoint(host,port);
        track();
        return operations.run('connect',token,signal=>tcpProvider.connect(Object.freeze({...address,signal})),peer=>{
          check();
          remote=bindPeer(peer);
          attach();
        },untrack);
      });
    }
    function transfer(input,buffer,offset,count,type,token) {
      check();
      if (!remote) return (input ? read : write)(buffer,offset,count,type);
      const slice=bufferAccess(buffer,offset,count,type,input);
      if (slice.count>limit) throw new RangeError('TCP buffer limit');
      if (!slice.count) return input ? 0 : undefined;
      if (input) return operations.run('read',token,signal=>remote.read(slice.count,signal),bytes=>{
        if (!(bytes instanceof Uint8Array)) fail('IOException','Invalid TCP read result');
        const source=bufferAccess(bytes);
        if (source.count>slice.count) fail('IOException','TCP response exceeds requested count');
        for (let i=0;i<source.count;i++) { tick(); slice.set(i,source.get(i)); }
        return source.count;
      });
      const bytes=new Uint8Array(slice.count);
      for (let i=0;i<bytes.length;i++) { tick(); bytes[i]=slice.get(i); }
      return operations.run('write',token,signal=>remote.write(bytes,signal),()=>{});
    }
    function asyncBuffer(input) {
      function invoke([type],buffer,...args) {
        if (args.length>3) throw new TypeError('Unexpected buffer arguments');
        const [offset,count,token]=args.length>=2 ? args : [undefined,undefined,args[0]];
        return task(token,()=>transfer(input,buffer,offset,count,type,token));
      }
      return withArgumentTypes((...args)=>invoke([],...args),invoke);
    }
    function attach() {
      stream=Object.freeze({
        get CanRead(){ return !disposed; }, get CanWrite(){ return !!(remote || respond) && !disposed; },
        CanSeek:false,CanTimeout:true,
        get DataAvailable(){ check(); return available>0; },
        get ReadTimeout(){ check(); return readTimeout || -1; },
        set ReadTimeout(value){ check(); readTimeout=Math.max(0,timeout(value,true)); },
        get WriteTimeout(){ check(); return writeTimeout || -1; },
        set WriteTimeout(value){ check(); writeTimeout=Math.max(0,timeout(value,true)); },
        Read:typed(read),Write:typed(write),Flush:check,Dispose:close,Close:close,
        ReadAsync:asyncBuffer(true),WriteAsync:asyncBuffer(false),
        ReadByte(){ const b=[0]; return read(b,0,1) ? b[0] : -1; },
        WriteByte(value){ write([value],0,1); }
      });
      tag(stream,'NetworkStream','System.Net.Sockets.NetworkStream','Stream','System.IO.Stream','IDisposable','System.IDisposable');
      streams.add(stream);
      if (remote && runtime.registerCooperative) {
        runtime.registerCooperative(stream,'Read',stream.ReadAsync);
        runtime.registerCooperative(stream,'Write',stream.WriteAsync);
        runtime.registerCooperative(stream,'ReadByte',async ()=>{
          const b=[0];
          return await transfer(true,b,0,1) ? b[0] : -1;
        });
        runtime.registerCooperative(stream,'WriteByte',value=>transfer(false,[value],0,1));
      }
    }
    const client=Object.freeze({
      Connect:connect,ConnectAsync:connectAsync,
      BeginConnect(host,port,callback,state){
        if (callback!=null && typeof callback!=='function') throw new TypeError('Expected a callback');
        connect(host,port);
        const result=Object.freeze({IsCompleted:true,CompletedSynchronously:true,AsyncState:state,
          AsyncWaitHandle:Object.freeze({WaitOne:()=>true,Dispose(){},Close(){}})});
        pending.set(result,client);
        tag(result,'IAsyncResult','System.IAsyncResult');
        callback?.(result);
        return result;
      },
      EndConnect(result){
        check();
        if (pending.get(result)!==client) fail('ArgumentException','Invalid TCP connection result');
        pending.delete(result);
      },
      GetStream(){ check(); return stream ?? invalid('TCP client not connected'); },
      get Connected(){ return !!stream; },
      get Available(){ check(); return available; },
      get ReceiveTimeout(){ check(); return readTimeout; }, set ReceiveTimeout(n){ check(); readTimeout=timeout(n); },
      get SendTimeout(){ check(); return writeTimeout; }, set SendTimeout(n){ check(); writeTimeout=timeout(n); },
      get NoDelay(){ check(); return noDelay; },
      set NoDelay(value){ check(); if (typeof value!=='boolean') throw new TypeError('Expected boolean'); noDelay=value; },
      Close:close,Dispose:close
    });
    tag(client,'TcpClient','System.Net.Sockets.TcpClient','IDisposable','System.IDisposable');
    instances.add(client);
    if (tcpProvider) runtime.registerCooperative?.(client,'Connect',connectAsync);
    if (args.length===2) connect(...args);
    else if (args.length && !(args.length===1 && [2,23].includes(args[0]))) unsupported('Unsupported TCP constructor');
    return client;
  }
  function member(value,key) {
    if (key==='ConnectAsync' && instances.has(value))
      return {get:()=>value.ConnectAsync,result:hints=>hints.length===3 ? 'ValueTask' : 'Task'};
    if ((key==='ReadAsync' || key==='WriteAsync') && streams.has(value))
      return {get:()=>value[key],result:hints=>(hints.length>=3 ? 'Task' : 'ValueTask')+(key==='ReadAsync' ? '<int>' : '')};
  }
  return {globals:{AddressFamily},classes:{TcpClient:create},member,dispose(){ for (const close of clients) close(); }};
}
