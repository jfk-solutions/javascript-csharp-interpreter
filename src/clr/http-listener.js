import { makeException, Thrown } from '../runtime/errors.js';
import { memoryStream } from './memory-stream.js';
import { uri } from './uri.js';

function failure(name,message) { return new Thrown(makeException(name,message)); }
function invalid(message) { throw failure('InvalidOperationException',message); }
function checkString(value,max=8192) {
  if (typeof value!=='string' || value.length>max || /[\0\r\n]/.test(value))
    throw failure('ArgumentException','Invalid HTTP text');
  return value;
}
function data(object,key,fallback) {
  if (!object || typeof object!=='object') throw new TypeError('Expected request data');
  const field=Object.getOwnPropertyDescriptor(object,key);
  if (!field) return fallback;
  if (!Object.hasOwn(field,'value')) throw new TypeError('Expected plain request data');
  return field.value;
}
function endpoint(value,prefix=false) {
  checkString(value);
  let url;
  try { url=new URL(value); } catch {}
  if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password ||
      value.includes('#') || prefix && (!value.endsWith('/') || value.includes('?')))
    throw failure('ArgumentException','Expected an absolute HTTP URL'+(prefix?' ending in /':''));
  return url;
}
function matches(prefix,url) {
  return prefix.protocol===url.protocol && prefix.port===url.port &&
    (prefix.hostname===url.hostname || ['+','*'].includes(prefix.hostname)) &&
    url.pathname.startsWith(prefix.pathname);
}
function payload(body) {
  if (typeof body==='string') {
    if (body.length>1048576) throw new RangeError('HTTP body limit');
    body=new TextEncoder().encode(body);
  }
  if (!(body instanceof Uint8Array)) throw new TypeError('Expected HTTP text or Uint8Array');
  const length=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get.call(body);
  if (length>1048576) throw new RangeError('HTTP body limit');
  return new Uint8Array(body);
}

// Limits are shared by the session. A listener belongs to its creating entry,
// while a different entry can wait for requests on a shared listener.
export function httpListeners(context) {
  const {tag,virtualHttpListener,capture,signal}=context;
  const {MemoryStream}=memoryStream(context).classes;
  const {Uri}=uri(context).classes;
  const indexes=new WeakMap(), running=new Set();
  const cleanups=new WeakMap();
  const entry=()=>context.entrySignal?.() ?? signal;
  function watch(owner,cancel) {
    if (owner===signal) return;
    let actions=cleanups.get(owner);
    if (!actions) {
      cleanups.set(owner,actions=new Set());
      owner.addEventListener('abort',()=>{
        for (const action of actions) action();
        actions.clear();
      },{once:true});
    }
    actions.add(cancel);
  }
  let active=0, waiting=0;
  function names(entries,mutable=false,query=false) {
    const values=new Map();
    function set(key,value,append=false) {
      checkString(key,1024);
      if (!query && !/^[a-z0-9!#$%&'*+.^_|~-]+$/i.test(key)) throw failure('ArgumentException','Invalid HTTP header');
      const lower=key.toLowerCase(),old=values.get(lower);
      if (!old && values.size>=128) throw new RangeError('HTTP collection limit');
      if (value==null) { values.delete(lower); return; }
      checkString(value);
      values.set(lower,[key,checkString(append && old ? old[1]+','+value : value)]);
    }
    const get=key=>values.get(checkString(key).toLowerCase())?.[1] ?? null;
    for (const [k,v] of entries) set(k,v,true);
    const api=Object.freeze({
      get Count(){return values.size;},get AllKeys(){return Array.from(values.values(),x=>x[0]);},
      Get:get,...(mutable && {Set:set,Add:(k,v)=>set(k,v,true),Remove:k=>set(k,null),Clear:()=>values.clear()})
    });
    indexes.set(api,key=>({type:'string',get:()=>get(key),set:mutable ? v=>set(key,v) : undefined}));
    tag(api,'NameValueCollection','System.Collections.Specialized.NameValueCollection',
      ...(!query ? ['WebHeaderCollection','System.Net.WebHeaderCollection'] : []));
    return {api,get,export:()=>Object.freeze(Object.fromEntries(values.values()))};
  }
  function incoming(input,routes,upgrade) {
    const url=endpoint(data(input,'url'));
    if (!routes.some(route=>matches(route,url))) throw new RangeError('Request outside listener prefixes');
    const HttpMethod=checkString(data(input,'method','GET'),32);
    if (!/^[A-Za-z]+$/.test(HttpMethod)) throw new TypeError('Invalid HTTP method');
    const raw=data(input,'headers',{});
    if (!raw || typeof raw!=='object') throw new TypeError('Invalid HTTP headers');
    const keys=Object.keys(raw);
    if (keys.length>128) throw new RangeError('HTTP header limit');
    const headers=names(keys.map(k=>[k,data(raw,k)]));
    const query=names(url.searchParams,false,true);
    const bytes=payload(data(input,'body',''));
    const request=Object.freeze({
      Url:Uri(url.href), RawUrl:url.pathname+url.search, HttpMethod, Headers:headers.api,
      QueryString:query.api, ContentType:headers.get('Content-Type'), ContentLength64:bytes.length,
      HasEntityBody:bytes.length>0, InputStream:MemoryStream(bytes,false),
      KeepAlive:headers.get('Connection')?.toLowerCase()!=='close',
      AcceptTypes:headers.get('Accept')?.split(',').map(s=>s.trim()) ?? [],IsWebSocketRequest:upgrade
    });
    tag(request,'HttpListenerRequest','System.Net.HttpListenerRequest');
    return request;
  }
  function outgoing(settle) {
    const stream=MemoryStream(), headers=names([],true);
    let status=200,description=null,length,closed=false;
    function check(){ if (closed) throw failure('ObjectDisposedException','Response closed'); }
    function finish(error) {
      if (closed) return;
      closed=true;
      stream.Close();
      settle(error);
    }
    function close(bytes) {
      if (closed) return;
      try {
        if (bytes!==undefined) stream.Write(bytes);
        const body=Uint8Array.from(stream.ToArray());
        if (length!==undefined && length!==body.length) throw failure('ProtocolViolationException','Response length mismatch');
        closed=true;
        stream.Close();
        settle(null,Object.freeze({status,description,headers:headers.export(),body}));
      } catch (error) { finish(error); throw error; }
    }
    const output=Object.freeze({
      Write:stream.Write, WriteByte:stream.WriteByte, WriteAsync:stream.WriteAsync,
      Flush:stream.Flush,FlushAsync:stream.FlushAsync,Close:()=>close(),Dispose:()=>close(),
      get CanWrite(){return !closed;},CanRead:false,CanSeek:false
    });
    tag(output,'Stream','System.IO.Stream','IDisposable','System.IDisposable');
    const response=Object.freeze({
      Headers:headers.api, OutputStream:output,
      get StatusCode(){return status;},
      set StatusCode(n){
        check();
        if (!Number.isInteger(n) || n<100 || n>999) throw failure('ProtocolViolationException','Invalid HTTP status');
        status=n;
      },
      get StatusDescription(){return description;},
      set StatusDescription(s){check();description=checkString(s);},
      get ContentType(){return headers.get('Content-Type');},
      set ContentType(s){check();headers.api.Set('Content-Type',s);},
      get ContentLength64(){return length ?? 0;},
      set ContentLength64(n){
        check();
        if (!Number.isSafeInteger(n) || n<0 || n>1048576) throw failure('ArgumentOutOfRangeException','Invalid response length');
        length=n;
      },
      Close:close,Dispose:()=>close(),Abort:()=>finish(failure('HttpListenerException','Response aborted'))
    });
    tag(response,'HttpListenerResponse','System.Net.HttpListenerResponse','IDisposable','System.IDisposable');
    return {response,finish};
  }
  function listener() {
    const owner=entry();
    const prefixes=new Map(), apm=new WeakMap();
    let closed=false, generation;
    function open() {
      if (closed || signal.aborted || owner.aborted) throw failure('ObjectDisposedException','Listener closed');
    }
    function edit() { open(); if (generation) invalid('Stop the virtual listener before changing prefixes'); }
    const Prefixes=Object.freeze({
      get Count(){return prefixes.size;},
      Add(value){
        edit();
        if (prefixes.size>=64) throw new RangeError('Listener prefix limit');
        prefixes.set(value,endpoint(value,true));
      },
      Remove(value){edit();return prefixes.delete(value);},
      Clear(){edit();prefixes.clear();},Contains:value=>prefixes.has(value)
    });
    function stop() {
      const current=generation;
      if (!current) return;
      running.delete(stop);
      cleanups.get(owner)?.delete(close);
      generation=undefined;
      const error=failure('HttpListenerException','Listener stopped');
      for (const pair of current.waiters.splice(0)) { waiting--; pair.reject(error); }
      for (const cancel of current.active) cancel(error);
      current.queue.length=0;
      current.controller.abort();
    }
    function close() { closed=true;stop(); }
    function start() {
      open();
      if (generation) return;
      if (!virtualHttpListener) throw failure('PlatformNotSupportedException','HttpListener requires virtualHttpListener');
      if (!prefixes.size) invalid('Register a prefix before starting');
      if (running.size>=16) throw new RangeError('Virtual listener limit');
      const routes=[...prefixes.values()];
      const current={controller:new AbortController(),waiters:[],queue:[],active:new Set()};
      generation=current;
      running.add(stop);
      watch(owner,close);
      function dispatch(input,upgrade) {
        return new Promise((resolve,reject)=>{
          if (current!==generation || signal.aborted || owner.aborted) throw new Error('Listener stopped');
          if (active>=32) throw new RangeError('Virtual request limit');
          const Request=incoming(input,routes,upgrade);
          if (current!==generation || signal.aborted || owner.aborted) throw new Error('Listener stopped');
          let socket,consumer;
          function release() {
            cleanups.get(consumer)?.delete(abandon);
            if (current.active.delete(cancel)) active--;
            Request.InputStream.Close();
          }
          function abandon() { cancel(failure('HttpListenerException','Request handler disposed')); }
          function cancel(error) {
            if (socket) socket.abort(error);
            else finish(error);
          }
          const {response:Response,finish}=outgoing((error,result)=>{
            if (socket) return;
            release();
            if (upgrade && !error) error=new Error('Upgrade declined with status '+result.status);
            if (error) reject(error); else resolve(result);
          });
          function AcceptWebSocketAsync(protocol) {
            if (!upgrade || socket || !current.active.has(cancel)) invalid('No pending WebSocket upgrade');
            if (!context.acceptWebSocket)
              throw failure('PlatformNotSupportedException','Import System.Net.WebSockets to accept upgrades');
            socket=context.acceptWebSocket(Request,protocol,release);
            // The upgraded peer now tracks its own accepting entry.
            cleanups.get(consumer)?.delete(abandon);
            finish();
            resolve(socket.peer);
            return Promise.resolve(socket.value);
          }
          const item=Object.freeze({Request,Response,AcceptWebSocketAsync});
          tag(item,'HttpListenerContext','System.Net.HttpListenerContext');
          function take(caller) {
            consumer=caller;
            if (caller!==owner) watch(caller,abandon);
            return item;
          }
          active++;
          current.active.add(cancel);
          if (current.waiters.length) {
            waiting--;
            current.waiters.shift().resolve(take);
          } else current.queue.push(take);
        });
      }
      try {
        virtualHttpListener(Object.freeze({prefixes:Object.freeze([...prefixes.keys()]),
          signal:current.controller.signal,request:input=>dispatch(input,false),openWebSocket:input=>dispatch(input,true)}));
      } catch {
        stop();
        throw failure('HttpListenerException','Virtual listener registration failed');
      }
    }
    function listening() {open(); if (!generation) invalid('Listener has not started');return generation;}
    function getAsync() {
      const current=listening(), caller=entry();
      if (current.queue.length) return Promise.resolve(current.queue.shift()(caller));
      if (waiting>=32) throw new RangeError('Pending listener wait limit');
      waiting++;
      const task=new Promise((resolve,reject)=>{
        const waiter={
          resolve(take){ cleanups.get(caller)?.delete(cancel); resolve(take(caller)); },
          reject(error){ cleanups.get(caller)?.delete(cancel); reject(error); }
        };
        function cancel() {
          const index=current.waiters.indexOf(waiter);
          if (index<0) return;
          current.waiters.splice(index,1);
          waiting--;
          reject(failure('HttpListenerException','Request handler disposed'));
        }
        current.waiters.push(waiter);
        if (caller!==owner) watch(caller,cancel);
      });
      task.catch(()=>{});
      return task;
    }
    function begin(callback,state) {
      if (callback!=null && typeof callback!=='function') throw new TypeError('Expected listener callback');
      const resume=capture(), task=getAsync();
      const caller=entry(),report=context.entryError?.() ?? context.onError;
      const record={ready:false};
      const result=Object.freeze({AsyncState:state,get IsCompleted(){return record.ready;},CompletedSynchronously:false});
      apm.set(result,record);
      tag(result,'IAsyncResult','System.IAsyncResult');
      function complete(item,error) {
        Object.assign(record,{item,error,ready:true});
        if (!callback || signal.aborted || owner.aborted || caller.aborted) return;
        try { resume(()=>callback(result)); }
        catch (reason) {
          item?.Response.Abort();
          if (!signal.aborted && !caller.aborted && !owner.aborted) return report?.(reason);
        }
      }
      task.then(item=>complete(item),error=>complete(undefined,error)).catch(()=>{});
      return result;
    }
    function end(result) {
      const record=apm.get(result);
      if (!record) throw failure('ArgumentException','Unknown or consumed listener result');
      if (!record.ready) invalid('Request not completed');
      apm.delete(result);
      if (record.error) throw record.error;
      return record.item;
    }
    const value=Object.freeze({
      Prefixes,get IsListening(){return !!generation;},
      Start:start,Stop:stop,Close:close,Dispose:close,Abort:close,
      GetContextAsync:getAsync,BeginGetContext:begin,EndGetContext:end,
      GetContext(){return listening().queue.shift()?.(entry()) ?? invalid('No queued request. Use GetContextAsync to wait');}
    });
    tag(value,'HttpListener','System.Net.HttpListener','IDisposable','System.IDisposable');
    return value;
  }
  return {
    classes:{HttpListener:listener},index:(value,key)=>indexes.get(value)?.(key),
    dispose(){for (const stop of running) stop();}
  };
}
