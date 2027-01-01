import {Thrown,makeException} from '../runtime/errors.js';
import {bytes,closeFrame,socketBuffers} from './virtual-websocket.js';

const limit=1048576;
const failure=()=>new Thrown(makeException('WebSocketException','WebSocket transport failed.'));
function fail(name,message) { throw new Thrown(makeException(name,message)); }
function invalid(message) { fail('InvalidOperationException',message); }
function field(value,key) {
  if (!value || typeof value!=='object') throw failure();
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  if (descriptor && !Object.hasOwn(descriptor,'value')) throw failure();
  return descriptor?.value;
}

function address(uri) {
  if (uri==null) fail('ArgumentNullException','Missing WebSocket URI');
  const text=Object.getOwnPropertyDescriptor(uri,'AbsoluteUri')?.value;
  if (typeof text!=='string' || text.length>8192 || !/^wss?:\/\//i.test(text) || /[\x00-\x20#\\]/.test(text))
    fail('ArgumentException','Expected an absolute ws or wss URI');
  let url;
  try { url=new URL(text); }
  catch { fail('ArgumentException','Invalid WebSocket URI'); }
  if (url.username || url.password || url.href.length>8192)
    fail('ArgumentException','Invalid WebSocket URI');
  return url.href;
}

// Capture the explicitly supplied peer methods once. Never expose a raw
// transport, invoke a getter on it, or copy any host error into a script.
function bindPeer(value) {
  const peer={protocol:field(value,'protocol')};
  for (const key of ['receive','send','close','abort']) {
    const fn=field(value,key);
    if (typeof fn!=='function') throw failure();
    peer[key]=(...args)=>Reflect.apply(fn,value,args);
  }
  return peer;
}

function readFrame(value) {
  const type=field(value,'type'), body=field(value,'body'), end=field(value,'endOfMessage');
  if (!(body instanceof Uint8Array) || typeof end!=='boolean') throw failure();
  if (type==='close') {
    if (!end || bytes(body).length) throw failure();
    return closeFrame(field(value,'status') ?? 1005,field(value,'description') ?? null);
  }
  if (type!=='binary' && type!=='text') throw failure();
  return {type,body:bytes(body),endOfMessage:end};
}

export function clientSockets(runtime,segments,result,sockets,register) {
  const {checkToken,access}=socketBuffers(runtime,segments);
  const active=new Map(), watched=new WeakSet();
  // A socket belongs to the entry that constructed it. A different entry
  // can borrow it and start a pending operation. The transport has no
  // separate cancellation handle for a receive, so abort that socket too.
  function watch(signal) {
    if (!signal || signal===runtime.signal || watched.has(signal)) return;
    watched.add(signal);
    signal.addEventListener('abort',()=>{
      for (const [abort,lifetime] of active) {
        if (lifetime.owner===signal || lifetime.operation===signal) abort();
      }
    },{once:true});
  }
  function ClientWebSocket() {
    const protocols=[], controller=new AbortController();
    const lifetime={owner:runtime.entrySignal?.(),operation:undefined};
    let state=0, protocol=null, status=null, description=null, peer, pending, disposed=false;
    let frame, cursor=0, sendType, sent=0, receiveType, received=0;
    function check() {
      if (disposed || runtime.signal.aborted || lifetime.owner?.aborted)
        fail('ObjectDisposedException','ClientWebSocket disposed');
    }
    function release() {
      active.delete(abort);
      controller.abort();
      frame=peer=undefined;
    }
    function abort(reason=failure()) {
      if (state>=5) return;
      state=6;
      pending?.(reason);
      const current=peer;
      release();
      try { current?.abort(); } catch { /* Never surface transport exceptions. */ }
    }
    function finish() { state=5; release(); }

    // At most one connect, receive or full close is outstanding. Cancellation
    // rejects it even when the host never settles its promise. A late reply
    // cannot write to script storage or bring a disposed connection back.
    function wait(token,start,deliver,late) {
      const resume=runtime.capture();
      const task=new Promise((resolve,reject)=>{
        let unsubscribe;
        function settle(reason,value) {
          if (pending!==settle) return;
          pending=undefined;
          lifetime.operation=undefined;
          unsubscribe?.();
          if (reason) reject(reason); else resolve(value);
        }
        pending=settle;
        lifetime.operation=runtime.entrySignal?.();
        watch(lifetime.operation);
        if (lifetime.operation?.aborted) { abort(); return; }
        if (token!=null) unsubscribe=runtime.subscribeCancellation(token,abort);
        function failed() { if (pending===settle) abort(); }
        function next() {
          if (pending!==settle) return;
          try { Promise.prototype.then.call(start(),received,failed); }
          catch { failed(); }
        }
        function received(raw) {
          if (pending!==settle) {
            try { late?.(raw); } catch { /* Already terminated. */ }
            return;
          }
          try {
            const value=resume(()=>deliver(raw));
            if (value===nextFrame) next();
            else settle(null,value);
          } catch (reason) { abort(reason); }
        }
        next();
      });
      task.catch(()=>{});
      return task;
    }
    const nextFrame=Symbol('receive next frame');
    const options=Object.freeze({
      AddSubProtocol(value) {
        check();
        if (state!==0) invalid('WebSocket options are read-only after connecting');
        if (typeof value!=='string' || !/^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/i.test(value) ||
            protocols.some(p=>p.toLowerCase()===value.toLowerCase()))
          fail('ArgumentException','Invalid or duplicate WebSocket protocol');
        if (protocols.length>=64) throw new RangeError('WebSocket protocol limit');
        protocols.push(value);
      }
    });
    function connect(uri,token) {
      check();
      if (state!==0) invalid('ClientWebSocket has already started');
      const url=address(uri);
      checkToken(token);
      if (!runtime.webSocketProvider) fail('PlatformNotSupportedException','No WebSocket provider configured');
      if (active.size>=64) throw new RangeError('Client WebSocket limit');
      const request=Object.freeze({url,protocols:Object.freeze(protocols.slice()),signal:controller.signal});
      state=1;
      active.set(abort,lifetime);
      watch(lifetime.owner);
      return wait(token,()=>runtime.webSocketProvider.connect(request),value=>{
        try { peer=bindPeer(value); } catch { throw failure(); }
        const selected=peer.protocol;
        if (selected!==null && !protocols.includes(selected)) throw failure();
        protocol=selected;
        state=2;
      },value=>bindPeer(value).abort());
    }
    function send(buffer,type,end,token) {
      check();
      checkToken(token);
      if (state!==2 && state!==4) invalid('WebSocket output is closed');
      if ((type!==0 && type!==1) || typeof end!=='boolean' || sendType!==undefined && type!==sendType)
        fail('WebSocketException','Invalid WebSocket message fragment');
      const src=access(buffer,false);
      if (src.count>limit-sent) throw new RangeError('WebSocket message limit');
      const body=new Uint8Array(src.count);
      for (let i=0;i<body.length;i++) { runtime.tick(); body[i]=src.get(i); }
      try { peer.send(body,type===0?'text':'binary',end); }
      catch { abort(); throw failure(); }
      sendType=end ? undefined : type;
      sent=end ? 0 : sent+body.length;
      return Promise.resolve();
    }
    function closed(value) {
      status=value.status;
      description=value.description;
      if (state===3) finish(); else state=4;
    }
    function copy(dest) {
      const count=Math.min(dest.count,frame.body.length-cursor);
      for (let i=0;i<count;i++) { runtime.tick(); dest.set(i,frame.body[cursor+i]); }
      cursor+=count;
      const drained=cursor===frame.body.length;
      const response=result(false,count,frame.type==='text'?0:1,drained && frame.endOfMessage);
      if (drained) { frame=undefined; cursor=0; }
      return response;
    }
    function receive(buffer,token) {
      check();
      checkToken(token);
      if (pending || state!==2 && state!==3) invalid('Cannot start a WebSocket receive');
      const dest=access(buffer,true);
      if (frame) return Promise.resolve(copy(dest));
      return wait(token,()=>peer.receive(),raw=>{
        let value;
        try { value=readFrame(raw); } catch { throw failure(); }
        if (value.type==='close') {
          closed(value);
          return result(false,0,2,true,status,description);
        }
        if (receiveType && receiveType!==value.type || value.body.length>limit-received) throw failure();
        received=value.endOfMessage ? 0 : received+value.body.length;
        receiveType=value.endOfMessage ? undefined : value.type;
        frame=value;
        return copy(dest);
      });
    }
    function close(code,reason,token,outputOnly=false) {
      check();
      checkToken(token);
      if (state===5) return Promise.resolve();
      if (state<2 || state===6 || pending && !outputOnly) invalid('Cannot start WebSocket close');
      closeFrame(code,reason);
      if (state!==3) {
        try { peer.close(code,reason); }
        catch { abort(); throw failure(); }
        // A provider can synchronously dispose the owner inside close().
        if (state===6) throw failure();
        if (state===4) { finish(); return Promise.resolve(); }
        state=3;
      }
      if (outputOnly) return Promise.resolve();
      let discarded=0;
      return wait(token,()=>peer.receive(),raw=>{
        let value;
        try { value=readFrame(raw); } catch { throw failure(); }
        if (value.type==='close') return closed(value);
        if (++discarded>256) throw failure();
        return nextFrame;
      });
    }
    const socket=Object.freeze({
      Options:options,get State(){return state;},get SubProtocol(){return protocol;},
      get CloseStatus(){return status;},get CloseStatusDescription(){return description;},
      ConnectAsync:connect,SendAsync:send,ReceiveAsync:receive,
      CloseAsync:(code,reason,token)=>close(code,reason,token),
      CloseOutputAsync:(code,reason,token)=>close(code,reason,token,true),
      Abort:()=>abort(),Dispose(){disposed=true;abort();}
    });
    sockets.add(socket);
    runtime.tag(options,'ClientWebSocketOptions','System.Net.WebSockets.ClientWebSocketOptions');
    runtime.tag(socket,'ClientWebSocket','System.Net.WebSockets.ClientWebSocket','WebSocket','System.Net.WebSockets.WebSocket',
      'IDisposable','System.IDisposable');
    register(options,'System.Net.WebSockets.ClientWebSocketOptions');
    register(socket,'System.Net.WebSockets.ClientWebSocket');
    return socket;
  }
  return {ClientWebSocket,dispose(){for (const abort of active.keys()) abort();}};
}
