import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';
import {BrowserWebSocketProvider,NodeWebSocketProvider} from '../src/providers/websocket.js';

const origins=['wss://example.test'];
const url='wss://example.test/feed?stream=1';

function fixture(Provider=BrowserWebSocketProvider,options={}) {
  const sockets=[];
  class Socket {
    listeners=new Map();
    readyState=0;
    bufferedAmount=0;
    sent=[];
    closed=[];
    constructor(url,protocols) {
      this.url=url;
      this.protocols=protocols;
      sockets.push(this);
    }
    addEventListener(event,listener) { this.listeners.set(event,listener); }
    removeEventListener(event,listener) {
      if (this.listeners.get(event)===listener) this.listeners.delete(event);
    }
    emit(event,data) { this.listeners.get(event)?.(data); }
    open(protocol='') {
      this.protocol=protocol;
      this.readyState=1;
      this.emit('open');
    }
    send(data) { this.sent.push(data); }
    close(...args) { this.closed.push(args); this.readyState=2; }
  }
  const provider=new Provider({origins,WebSocket:Socket,...options});
  const controller=new AbortController();
  const connect=(request={})=>provider.connect({url,signal:controller.signal,...request});
  return {sockets,controller,connect,provider};
}

test('ClientWebSocket splits complete provider messages into script buffers and disposes the transport',async t=>{
  const {sockets,provider}=fixture();
  const app=await new CSharpInterpreter({providers:{websocket:provider}}).createAsync(`
    using System;
    using System.Net.WebSockets;
    using System.Threading;
    using System.Threading.Tasks;
    class App {
      ClientWebSocket client = new ClientWebSocket();
      public async Task<string> Run() {
        await client.ConnectAsync(new Uri("wss://example.test/"),CancellationToken.None);
        var buffer = new ArraySegment<byte>(new byte[2]);
        var first = await client.ReceiveAsync(buffer,CancellationToken.None);
        var last = await client.ReceiveAsync(buffer,CancellationToken.None);
        return $"{first.Count}/{first.EndOfMessage}/{last.Count}/{last.EndOfMessage}/{buffer.Array[0]}";
      }
    }`,'App');
  t.after(()=>app.dispose());
  const result=app.invoke('Run');
  const [socket]=sockets;
  socket.open();
  socket.emit('message',{data:'abc'});
  assert.equal(await result,'2/False/1/True/99');
  app.dispose();
  assert.equal(socket.listeners.size,0);
  assert.equal(socket.closed.length,1);
});

test('outbound WebSockets require exact explicit origins, protocols and a live cancellation signal',async()=>{
  for (const invalid of [[],['https://example.test'],['wss://example.test/x'],['ws://user@host']])
    assert.throws(()=>fixture(BrowserWebSocketProvider,{origins:invalid}),TypeError);
  const {sockets,controller,connect}=fixture();
  for (const target of ['ws://example.test','wss://example.test:444','wss://example.test.invalid',
    'wss://user@example.test','wss://example.test/#x','file:///file','https://example.test'])
    await assert.rejects(connect({url:target}));
  await assert.rejects(connect({protocols:['a','a']}),/protocol/);
  await assert.rejects(connect({signal:null}),/AbortSignal/);
  controller.abort();
  await assert.rejects(connect(),{name:'AbortError'});
  assert.equal(sockets.length,0);
});

for (const Provider of [BrowserWebSocketProvider,NodeWebSocketProvider]) {
  test(Provider.name+' reassembles UTF-8 fragments and preserves message and close order',async()=>{
    const {sockets,connect}=fixture(Provider);
    const task=connect({protocols:['foo','bar']});
    const [socket]=sockets;
    assert.equal(socket.url,url);
    assert.deepEqual(socket.protocols,['foo','bar']);
    assert.equal(socket.binaryType,'arraybuffer');
    socket.open('bar');
    const peer=await task;
    assert.equal(peer.protocol,'bar');
    const first=Uint8Array.of(0xe2,0x82);
    peer.send(first,'text',false);
    first.fill(0);
    assert.throws(()=>peer.send(Uint8Array.of(0)),/fragment/);
    assert.equal(socket.sent.length,0);
    peer.send(Uint8Array.of(0xac),'text');
    peer.send(Uint8Array.of(1),'binary',false);
    peer.send(Uint8Array.of(2,3));
    assert.deepEqual(socket.sent,['€',Uint8Array.of(1,2,3)]);
    const pending=peer.receive();
    await assert.rejects(peer.receive(),/pending/);
    socket.emit('message',{data:'€'});
    assert.deepEqual(await pending,{type:'text',body:Uint8Array.of(0xe2,0x82,0xac),endOfMessage:true});
    const binary=Uint8Array.of(9,8);
    socket.emit('message',{data:binary.buffer});
    binary.fill(0);
    peer.close(3001,'done');
    assert.deepEqual(socket.closed,[[3001,'done']]);
    socket.emit('close',{code:3001,reason:'done'});
    assert.equal(peer.signal.aborted,true);
    assert.equal(socket.listeners.size,0);
    assert.deepEqual(await peer.receive(),{type:'binary',body:Uint8Array.of(9,8),endOfMessage:true});
    assert.deepEqual(await peer.receive(),{type:'close',status:3001,description:'done',body:new Uint8Array(),endOfMessage:true});
    await assert.rejects(peer.receive(),/closed/);
  });
}

test('cancel, abort, transport failure and failed negotiation release all listeners and reject waiters',async()=>{
  for (const event of ['cancel','abort','error','protocol','handshake']) {
    const {sockets,connect,controller}=fixture();
    const task=connect();
    const [socket]=sockets;
    if (event==='handshake') {
      controller.abort();
      await assert.rejects(task,{name:'AbortError'});
    } else if (event==='protocol') {
      socket.open('unrequested');
      await assert.rejects(task,/protocol/);
    } else {
      socket.open();
      const peer=await task;
      const pending=peer.receive();
      if (event==='cancel') controller.abort();
      else if (event==='abort') peer.abort();
      else socket.emit('error');
      await assert.rejects(pending,event==='error' ? /transport/ : {name:'AbortError'});
      assert.equal(peer.signal.aborted,true);
      peer.abort();
    }
    assert.equal(socket.closed.length,1);
    assert.equal(socket.listeners.size,0);
  }
});

test('WebSocket limits count encoded bytes, queued messages and fragmented sends',async()=>{
  const {sockets,connect}=fixture(NodeWebSocketProvider,{maxMessageBytes:4,maxQueueBytes:5});
  const task=connect();
  const [socket]=sockets;
  socket.open();
  const peer=await task;
  assert.throws(()=>peer.send('€€'),RangeError);
  peer.send('a','text',false);
  assert.throws(()=>peer.send('abcd'),RangeError);
  peer.send('b');
  socket.bufferedAmount=5;
  assert.throws(()=>peer.send('x'),/queue/);
  assert.deepEqual(socket.sent,['ab']);
  socket.emit('message',{data:'€'});
  socket.emit('message',{data:'€'});
  await assert.rejects(peer.receive(),RangeError);
  assert.equal(peer.signal.aborted,true);
  assert.equal(socket.listeners.size,0);
});
