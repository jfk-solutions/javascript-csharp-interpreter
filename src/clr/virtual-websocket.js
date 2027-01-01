import { Thrown,makeException } from '../runtime/errors.js';
import { bufferAccess } from './memory-stream.js';

const limit=1048576;
// Multiple session entries may accept upgrades from one shared listener.
// The listener still owns its generation. Each acceptor can independently
// revoke its live sockets with one signal listener, regardless of peer count.
const accepted=new WeakMap();
function track(owner,abort) {
  let active=accepted.get(owner);
  if (!active) {
    active=new Set();
    accepted.set(owner,active);
    owner.addEventListener('abort',()=>{
      for (const stop of active) stop();
    },{once:true});
  }
  active.add(abort);
  return active;
}
const width=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;
function error(message) { return new Thrown(makeException('WebSocketException',message)); }
function invalid(message) { throw new Thrown(makeException('InvalidOperationException',message)); }
export function closeFrame(status,description) {
  if (!Number.isInteger(status) || status<1000 || status>=5000 || [1004,1006,1015].includes(status) ||
      description!=null && (typeof description!=='string' || description.length>123 ||
      new TextEncoder().encode(description).length>123) || status===1005 && description)
    throw new Thrown(makeException('ArgumentException','Invalid WebSocket close status or description'));
  return Object.freeze({type:'close',status,description,endOfMessage:true,body:new Uint8Array()});
}
function bounded(queue,size,used) {
  if (size>limit-used || queue.length>=256) throw new RangeError('Virtual WebSocket queue limit');
}
export function bytes(body) {
  if (typeof body==='string') {
    if (body.length>limit) throw new RangeError('Virtual WebSocket message limit');
    body=new TextEncoder().encode(body);
  }
  if (!(body instanceof Uint8Array)) throw new TypeError('Expected text or Uint8Array');
  if (width.call(body)>limit) throw new RangeError('Virtual WebSocket message limit');
  return new Uint8Array(body);
}

export function socketBuffers(runtime,segments) {
  function checkToken(token) {
    if (token==null) return;
    if (!runtime.cancellationError) throw new TypeError('Expected a cancellation token');
    const canceled=runtime.cancellationError(token);
    if (canceled) throw canceled;
  }
  function access(buffer,write) {
    const segment=segments.get(buffer) ?? runtime.arraySegment(buffer);
    return segment ? bufferAccess(segment.array,segment.offset,segment.count,undefined,write)
      : bufferAccess(buffer,undefined,undefined,undefined,write);
  }
  return {checkToken,access};
}

// The two directions have distinct capabilities. Only the script sees CLR
// buffers and cancellation tokens. Only the host sees the peer and its signal.
export function virtualSocket(runtime,segments,result,request,protocol,release) {
  const owner=runtime.entrySignal?.() ?? runtime.signal;
  if (owner.aborted) throw error('WebSocket acceptor disposed');
  if (protocol!=null && (typeof protocol!=='string' || !/^[a-z0-9._+-]{1,128}$/i.test(protocol) ||
      !request.Headers.Get('Sec-WebSocket-Protocol')?.split(',').some(s=>s.trim()===protocol)))
    throw error('WebSocket protocol was not offered');
  const controller=new AbortController();
  const inbound=[],outbound=[];
  let state=2, status=null, description=null, pending, reader, closing;
  let received=0,sent=0,cursor=0,sendType,peerType,peerClosed=false;
  const {checkToken,access}=socketBuffers(runtime,segments);
  function complete(waiter,reason,value) {
    if (!waiter) return;
    waiter.unsubscribe?.();
    if (reason) waiter.reject(reason); else waiter.resolve(value);
  }
  function finish(reason) {
    if (state>=5) return;
    state=reason ? 6 : 5;
    active.delete(abort);
    const failure=reason ?? error('WebSocket closed');
    complete(pending,failure); pending=undefined;
    complete(reader,failure); reader=undefined;
    complete(closing,reason); closing=undefined;
    inbound.length=0;
    if (reason) outbound.length=0;
    release();
    controller.abort();
  }
  function abort() { finish(error('WebSocket aborted')); }
  function wait(token,assign) {
    const task=new Promise((resolve,reject)=>{
      const waiter={resolve,reject,resume:runtime.capture()};
      assign(waiter);
      if (token!=null) waiter.unsubscribe=runtime.subscribeCancellation(token,reason=>finish(reason));
    });
    task.catch(()=>{});
    return task;
  }
  function emit(frame) {
    if (reader) {
      complete(reader,null,frame);
      reader=undefined;
    } else {
      bounded(outbound,frame.body.length,sent);
      outbound.push(frame);
      sent+=frame.body.length;
    }
  }
  function deliver() {
    if (!pending || !inbound.length) return;
    const waiter=pending;
    pending=undefined;
    try {
      const value=waiter.resume(()=>{
        const frame=inbound[0];
        if (frame.type==='close') {
          inbound.shift();
          status=frame.status;
          description=frame.description;
          if (state===3) finish(); else state=4;
          return result(false,0,2,true,status,description);
        }
        const count=Math.min(waiter.dest.count,frame.body.length-cursor);
        for (let i=0;i<count;i++) { runtime.tick(); waiter.dest.set(i,frame.body[cursor+i]); }
        cursor+=count;
        const drained=cursor===frame.body.length;
        if (drained) { inbound.shift();received-=frame.body.length;cursor=0; }
        return result(false,count,frame.type==='text'?0:1,drained && frame.endOfMessage);
      });
      complete(waiter,null,value);
    } catch (reason) { complete(waiter,reason);abort(); }
  }
  function receiveAsync(buffer,token) {
    checkToken(token);
    if (state!==2 && state!==3 || pending || closing) invalid('Cannot start a WebSocket receive');
    const dest=access(buffer,true);
    const task=wait(token,waiter=>{pending=waiter;waiter.dest=dest;});
    deliver();
    return task;
  }
  function sendAsync(buffer,type,end,token) {
    checkToken(token);
    if (state!==2 && state!==4) invalid('WebSocket output is closed');
    if ((type!==0 && type!==1) || typeof end!=='boolean' || sendType!==undefined && sendType!==type)
      throw error('Invalid WebSocket message fragment');
    const source=access(buffer,false);
    bounded(outbound,source.count,sent);
    const body=new Uint8Array(source.count);
    for (let i=0;i<body.length;i++) {runtime.tick();body[i]=source.get(i);}
    emit(Object.freeze({type:type===0?'text':'binary',body,endOfMessage:end}));
    sendType=end ? undefined : type;
    return Promise.resolve();
  }
  function close(code,reason,token,outputOnly=false) {
    checkToken(token);
    if (state===5) return Promise.resolve();
    if (state===6 || closing || !outputOnly && pending) invalid('Cannot start WebSocket close');
    if (state!==3) emit(closeFrame(code,reason));
    state=3;
    if (peerClosed && !pending) { finish(); return Promise.resolve(); }
    return outputOnly ? Promise.resolve() : wait(token,waiter=>{closing=waiter;});
  }
  const socket=Object.freeze({
    get State(){return state;},get CloseStatus(){return status;},get CloseStatusDescription(){return description;},
    SubProtocol:protocol ?? null,ReceiveAsync:receiveAsync,SendAsync:sendAsync,
    CloseAsync:(code,reason,token)=>close(code,reason,token),
    CloseOutputAsync:(code,reason,token)=>close(code,reason,token,true),
    Abort:abort,Dispose:abort
  });
  const peer=Object.freeze({
    protocol:protocol ?? null,signal:controller.signal,
    send(body,type=typeof body==='string'?'text':'binary',endOfMessage=true) {
      if (owner.aborted || peerClosed || state!==2) throw new Error('Virtual WebSocket closed');
      if (!['text','binary'].includes(type) || typeof endOfMessage!=='boolean' || peerType && type!==peerType)
        throw new TypeError('Invalid message fragment');
      const copy=bytes(body);
      bounded(inbound,copy.length,received);
      inbound.push({type,body:copy,endOfMessage});
      received+=copy.length;
      peerType=endOfMessage ? undefined : type;
      deliver();
    },
    receive() {
      if (owner.aborted) return Promise.reject(new Error('Virtual WebSocket closed'));
      if (outbound.length) {
        const frame=outbound.shift();
        sent-=frame.body.length;
        return Promise.resolve(frame);
      }
      if (state>=5 || reader) return Promise.reject(new Error('Virtual WebSocket closed or receive pending'));
      return new Promise((resolve,reject)=>{reader={resolve,reject};});
    },
    close(code=1000,reason=null) {
      if (peerClosed || state>=5) return;
      const frame=closeFrame(code,reason);
      peerClosed=true;
      if (state===3 && !pending) {
        status=code; description=reason;
        finish();
      } else {
        inbound.push(frame);
        deliver();
      }
    },
    abort
  });
  const value=Object.freeze({WebSocket:socket,RequestUri:request.Url,Headers:request.Headers,IsLocal:false});
  runtime.tag(socket,'WebSocket','System.Net.WebSockets.WebSocket','IDisposable','System.IDisposable');
  runtime.tag(value,'HttpListenerWebSocketContext','System.Net.WebSockets.HttpListenerWebSocketContext',
    'WebSocketContext','System.Net.WebSockets.WebSocketContext');
  const active=track(owner,abort);
  return {value,peer,abort,socket};
}
