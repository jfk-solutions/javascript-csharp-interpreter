import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { FetchProvider, HttpFileSystemProvider } from '../src/providers/fetch.js';
import { BrowserWebSocketProvider } from '../src/providers/websocket.js';

const origin = 'https://fixtures.invalid';
for (const kind of ['request','load']) {
  test(kind+' aborts before headers and discards a late fetch body exactly once',async()=>{
    const controller = new AbortController();
    const {signal} = controller;
    let reply, cancels = 0, calls = 0;
    const fetch = ()=>{
      calls++;
      return new Promise(resolve=>{reply=resolve;});
    };
    const task = kind==='request'
      ? new FetchProvider({origins:[origin],fetch}).request({method:'GET',url:origin,headers:{},signal})
      : new HttpFileSystemProvider(origin,['/a','/b'],{fetch,signal}).load();
    const outcome = task.then(()=>null,error=>error);
    controller.abort();
    const early = await Promise.race([outcome,setImmediate('pending')]);
    reply(new Response(new ReadableStream({cancel(){cancels++;}})));
    assert.equal(await outcome,signal.reason);
    await setImmediate();
    assert.equal(early,signal.reason);
    assert.equal(getEventListeners(signal,'abort').length,0);
    assert.equal(calls,1);
    assert.equal(cancels,1);
  });
}

test('aborting a WebSocket close handshake rejects reads without closing the transport twice',async()=>{
  const controller = new AbortController();
  let socket, closes = 0;
  class Socket extends EventTarget {
    constructor() { super(); socket=this; }
    close() { closes++; }
  }
  const provider = new BrowserWebSocketProvider({origins:['wss://fixtures.invalid'],WebSocket:Socket});
  const task = provider.connect({url:'wss://fixtures.invalid',signal:controller.signal});
  socket.dispatchEvent(new Event('open'));
  const peer = await task;
  const pending = peer.receive();
  peer.close();
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(peer.signal.aborted,true);
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
  for (const event of ['open','message','close','error']) assert.equal(getEventListeners(socket,event).length,0);
  assert.equal(closes,1);
});
