import { AddressFamily, addressText } from './ip-address.js';
import { bufferAccess } from './memory-stream.js';
import { Thrown, makeException } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';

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

// A synchronous virtual peer. The endpoint is an opaque key, never resolved.
// Both directions copy byte values so neither side can retain the other's array.
export function sockets({virtualTcp,tag,tick,registerEnum}) {
  registerEnum('System.Net.Sockets.AddressFamily',AddressFamily);
  const clients = new Set(), pending = new WeakMap();
  let total = 0;
  function create(...args) {
    let stream, disposed=false, readTimeout=0, writeTimeout=0, noDelay=false;
    let queue=[], head=0, position=0, available=0, respond;
    function check() { if (disposed) fail('ObjectDisposedException','TCP client closed'); }
    function close() {
      if (disposed) return;
      disposed=true;
      clients.delete(close);
      total-=available;
      available=0;
      queue=[];
      respond=undefined;
      stream=undefined;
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
      const source=bufferAccess(buffer,offset,count,type,false);
      if (source.count>limit) throw new RangeError('Virtual TCP write limit');
      if (!source.count) return;
      if (!respond) unsupported('Virtual TCP peer does not accept writes');
      const copy=new Uint8Array(source.count);
      for (let i=0;i<copy.length;i++) { tick(); copy[i]=source.get(i); }
      receive(respond(copy));
    }
    const typed = fn=>withArgumentTypes(fn,([type],buf,offset,count)=>fn(buf,offset,count,type));
    function connect(host,port) {
      check();
      if (stream) invalid('TCP client already connected');
      if (!virtualTcp) unsupported('TcpClient requires virtualTcp');
      if (typeof host!=='string') host=addressText(host);
      if (!host || host.length>1024 || /[\0\r\n]/.test(host)) fail('ArgumentException','Invalid virtual host');
      if (!Number.isInteger(port) || port<0 || port>65535) fail('ArgumentOutOfRangeException','Invalid port');
      if (clients.size>=128) throw new RangeError('Virtual TCP client limit');
      const peer=virtualTcp(Object.freeze({host,port}));
      check();
      if (stream) invalid('TCP client already connected');
      if (clients.size>=128) throw new RangeError('Virtual TCP client limit');
      if (peer===null) fail('SocketException','Virtual connection refused');
      if (!peer || typeof peer!=='object' || peer instanceof Promise) throw new TypeError('Expected a synchronous virtual TCP peer');
      const handler=ownValue(peer,'write');
      if (handler!==undefined && typeof handler!=='function') throw new TypeError('Expected virtual TCP write callback');
      receive(ownValue(peer,'initial'));
      respond=handler;
      clients.add(close);
      stream=Object.freeze({
        get CanRead(){ return !disposed; }, get CanWrite(){ return !!respond && !disposed; },
        CanSeek:false,CanTimeout:true,
        get DataAvailable(){ check(); return available>0; },
        get ReadTimeout(){ check(); return readTimeout || -1; },
        set ReadTimeout(value){ check(); readTimeout=Math.max(0,timeout(value,true)); },
        get WriteTimeout(){ check(); return writeTimeout || -1; },
        set WriteTimeout(value){ check(); writeTimeout=Math.max(0,timeout(value,true)); },
        Read:typed(read),Write:typed(write),Flush:check,Dispose:close,Close:close,
        ReadByte(){ const b=[0]; return read(b,0,1) ? b[0] : -1; },
        WriteByte(value){ write([value],0,1); }
      });
      tag(stream,'NetworkStream','System.Net.Sockets.NetworkStream','Stream','System.IO.Stream','IDisposable','System.IDisposable');
    }
    const client=Object.freeze({
      Connect:connect,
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
    if (args.length===2) connect(...args);
    else if (args.length && !(args.length===1 && [2,23].includes(args[0]))) unsupported('Unsupported TCP constructor');
    return client;
  }
  return {globals:{AddressFamily},classes:{TcpClient:create},dispose(){ for (const close of clients) close(); }};
}
