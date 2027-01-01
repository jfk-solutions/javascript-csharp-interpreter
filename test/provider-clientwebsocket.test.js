import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const source=`
  using System;
  using System.Net.WebSockets;
  using System.Threading;
  using System.Threading.Tasks;
  class Client {
    ClientWebSocket client = new ClientWebSocket();
    CancellationTokenSource stop = new CancellationTokenSource();
    public void Add(string name) => client.Options.AddSubProtocol(name);
    public async Task<string> Connect(string url) {
      await client.ConnectAsync(new Uri(url),stop.Token);
      return $"{client.State}:{client.SubProtocol}";
    }
    public async Task<string> Read() {
      var buffer = new byte[]{99,0,0,99};
      var part = new ArraySegment<byte>(buffer,1,2);
      var frame = await client.ReceiveAsync(part,stop.Token);
      return $"{frame.MessageType}:{frame.Count}:{frame.EndOfMessage}:{Convert.ToHexString(buffer)}";
    }
    public ClientWebSocket Share() => client;
    public void Borrow(ClientWebSocket socket) => client = socket;
    public byte[] Buffer() => new byte[]{9,8};
    public async Task ReadInto(byte[] buffer) {
      await client.ReceiveAsync(new ArraySegment<byte>(buffer),stop.Token);
    }
    public async Task Send() {
      var data = new byte[]{9,65,66,9};
      var slice = new ArraySegment<byte>(data,1,2);
      await client.SendAsync(slice,WebSocketMessageType.Text,false,stop.Token);
      data[1] = 67;
      await client.SendAsync(slice,WebSocketMessageType.Text,true,stop.Token);
    }
    public async Task<string> Close() {
      await client.CloseAsync(WebSocketCloseStatus.NormalClosure,"bye",stop.Token);
      return $"{client.State}:{client.CloseStatus}:{client.CloseStatusDescription}";
    }
    public async Task<string> CloseOutput() {
      await client.CloseOutputAsync(WebSocketCloseStatus.NormalClosure,"bye",stop.Token);
      return client.State.ToString();
    }
    public async Task<string> Cancelable() {
      try { return await Read(); }
      catch (OperationCanceledException) { return client.State.ToString(); }
    }
    public void Cancel() => stop.Cancel();
    public void Abort() => client.Abort();
    public string State() => client.State.ToString();
  }
`;

const url='wss://example.invalid/chat?q=1';
async function app(t,websocket) {
  const instance=await new CSharpInterpreter(websocket ? {providers:{websocket}} : {}).createAsync(source,'Client');
  t.after(()=>instance.dispose());
  return instance;
}

function fake(protocol=null) {
  const sent=[], frames=[], controller=new AbortController();
  const peer={
    protocol,signal:controller.signal,
    send(body,type,endOfMessage) { sent.push({body,type,endOfMessage}); },
    receive() { return frames.shift() ?? new Promise(()=>{}); },
    close(status,description) { sent.push({status,description}); },
    abort() { controller.abort(); }
  };
  const provider={async connect(request) { provider.request=request; return peer; }};
  return {provider,sent,frames,peer};
}

async function clients(t,...providers) {
  const websocket={connect(request){return providers.shift().connect(request);}};
  const session=await new CSharpInterpreter({providers:{websocket}}).createSessionAsync(source);
  t.after(()=>session.dispose());
  return ()=>session.createWithBindings({},'Client');
}

test('entry disposal cancels a late connect and leaves an open sibling usable',async t=>{
  const late=fake(), other=fake();
  const waiting=Promise.withResolvers();
  let signal;
  const create=await clients(t,{connect(request){signal=request.signal;return waiting.promise;}},other.provider);
  const first=create(), second=create();
  const opening=first.invoke('Connect',url);
  await second.invoke('Connect',url);
  first.dispose();
  assert.equal(signal.aborted,true);
  await assert.rejects(opening);
  waiting.resolve(late.peer);
  await waiting.promise;
  assert.equal(late.peer.signal.aborted,true);
  assert.equal(other.provider.request.signal.aborted,false);
  await second.invoke('Send');
  assert.equal(other.sent.length,2);
  second.dispose();
  assert.equal(other.peer.signal.aborted,true);
  assert.equal(other.provider.request.signal.aborted,true);
});

test('pending receives and close handshakes abort once when their owning entry is disposed',async t=>{
  for (const read of [true,false]) {
    const {provider,peer,frames}=fake();
    const waiting=Promise.withResolvers();
    frames.push(waiting.promise);
    let aborted=0;
    peer.abort=()=>{aborted++;};
    const create=await clients(t,provider);
    const client=create(), buffer=client.invoke('Buffer');
    await client.invoke('Connect',url);
    const pending=read ? client.invoke('ReadInto',buffer) : client.invoke('Close');
    assert.equal(frames.length,0);
    client.dispose();
    client.dispose();
    assert.equal(provider.request.signal.aborted,true);
    await assert.rejects(pending);
    waiting.resolve({type:'binary',body:Uint8Array.of(1,2),endOfMessage:true});
    await waiting.promise;
    assert.deepEqual(Array.from(buffer),[9,8]);
    assert.equal(aborted,1);
  }
});

test('borrowed sockets track the current operation separately from their original owner',async t=>{
  const {provider,peer,frames}=fake();
  const create=await clients(t,provider);
  const owner=create(), borrower=create(), next=create();
  const socket=owner.invoke('Share');
  borrower.invoke('Borrow',socket);
  await borrower.invoke('Connect',url);
  frames.push(Promise.resolve({type:'binary',body:Uint8Array.of(4),endOfMessage:true}));
  assert.equal(await borrower.invoke('Read'),'Binary:1:True:63040063');
  borrower.dispose();
  assert.equal(owner.invoke('State'),'Open');
  assert.equal(peer.signal.aborted,false);
  next.invoke('Borrow',socket);
  const reading=next.invoke('Read');
  next.dispose();
  await assert.rejects(reading);
  assert.equal(peer.signal.aborted,true);
  assert.equal(owner.invoke('State'),'Aborted');
});

test('disposing the socket creator invalidates a socket even if a sibling started the connection',async t=>{
  const {provider,peer}=fake();
  const create=await clients(t,provider);
  const owner=create(), other=create();
  other.invoke('Borrow',owner.invoke('Share'));
  await other.invoke('Connect',url);
  owner.dispose();
  assert.equal(peer.signal.aborted,true);
  await assert.rejects(other.invoke('Send'),/disposed/);
});

test('ClientWebSocket requires explicit host transport and validates addresses and protocols before connecting',async t=>{
  const isolated=await app(t);
  await assert.rejects(isolated.invoke('Connect',url),/WebSocket provider/);
  const {provider}=fake();
  const client=await app(t,provider);
  for (const address of ['https://example.invalid/','ws://user:password@example.invalid/','wss://example.invalid/#hash'])
    await assert.rejects(client.invoke('Connect',address),/WebSocket|ws or wss/);
  client.invoke('Add','chat');
  for (const name of ['CHAT','a,b','invalid protocol',''])
    assert.throws(()=>client.invoke('Add',name),/protocol/);
  assert.equal(provider.request,undefined);
  assert.equal(client.invoke('State'),'None');
});

test('outbound WebSocket uses the supplied peer, copies segments, and splits received messages across buffers',async t=>{
  const {provider,sent,frames}=fake('chat');
  const client=await app(t,provider);
  client.invoke('Add','chat');
  assert.equal(await client.invoke('Connect',url),'Open:chat');
  assert.equal(provider.request.url,url);
  assert.deepEqual(provider.request.protocols,['chat']);
  assert.equal(provider.request.signal.aborted,false);
  assert.throws(()=>client.invoke('Add','later'),/read-only/);
  await client.invoke('Send');
  assert.deepEqual(sent,[
    {body:Uint8Array.of(65,66),type:'text',endOfMessage:false},
    {body:Uint8Array.of(67,66),type:'text',endOfMessage:true}
  ]);
  const body=Uint8Array.of(1,2,3);
  frames.push(Promise.resolve({type:'binary',body,endOfMessage:true}));
  assert.equal(await client.invoke('Read'),'Binary:2:False:63010263');
  body.fill(99);
  assert.equal(await client.invoke('Read'),'Binary:1:True:63030063');
  frames.push(Promise.resolve({type:'close',status:1000,description:'ack',body:new Uint8Array(),endOfMessage:true}));
  assert.equal(await client.invoke('Close'),'Closed:NormalClosure:ack');
  assert.deepEqual(sent.at(-1),{status:1000,description:'bye'});
  assert.equal(provider.request.signal.aborted,true);
});

test('cancel and disposal release pending provider calls even when the host never settles',async t=>{
  const {provider,peer}=fake();
  const client=await app(t,provider);
  await client.invoke('Connect',url);
  const reading=client.invoke('Cancelable');
  client.invoke('Cancel');
  assert.equal(await reading,'Aborted');
  assert.equal(peer.signal.aborted,true);
  let signal;
  const pending=await app(t,{connect(request){ signal=request.signal; return new Promise(()=>{}); }});
  const opening=pending.invoke('Connect',url);
  assert.equal(pending.invoke('State'),'Connecting');
  pending.dispose();
  assert.equal(signal.aborted,true);
  await assert.rejects(opening);
});

test('ClientWebSocket accepts either close order and retains the remote close status',async t=>{
  for (const localFirst of [true,false]) {
    const {provider,frames,sent}=fake();
    const client=await app(t,provider);
    await client.invoke('Connect',url);
    if (localFirst) assert.equal(await client.invoke('CloseOutput'),'CloseSent');
    frames.push(Promise.resolve({type:'close',status:1001,description:'end',body:new Uint8Array(),endOfMessage:true}));
    assert.equal(await client.invoke('Read'),'Close:0:True:63000063');
    assert.equal(client.invoke('State'),localFirst?'Closed':'CloseReceived');
    assert.equal(await client.invoke('Close'),'Closed:EndpointUnavailable:end');
    assert.deepEqual(sent,[{status:1000,description:'bye'}]);
  }
});

test('an aborted connect ignores a late result and unrequested subprotocols fail closed',async t=>{
  const {peer}=fake();
  let resolvePeer;
  const waiting=await app(t,{connect:()=>new Promise(resolve=>{resolvePeer=resolve;})});
  const pending=waiting.invoke('Connect',url);
  waiting.invoke('Abort');
  resolvePeer(peer);
  await assert.rejects(pending,/WebSocket transport failed/);
  assert.equal(peer.signal.aborted,true);
  assert.equal(waiting.invoke('State'),'Aborted');
  const unexpected=fake('unknown');
  const client=await app(t,unexpected.provider);
  await assert.rejects(client.invoke('Connect',url),/WebSocket transport failed/);
  assert.equal(unexpected.peer.signal.aborted,true);
});

test('provider failures and malformed WebSocket data never disclose host errors or invoke frame getters',async t=>{
  const denied=await app(t,{async connect(){throw new Error('private failure details');}});
  await assert.rejects(denied.invoke('Connect',url),/^(?:Error: )?WebSocket transport failed\.$/);
  const {provider,frames,peer}=fake();
  const client=await app(t,provider);
  await client.invoke('Connect',url);
  let touched=false;
  frames.push(Promise.resolve({type:'text',endOfMessage:true,get body(){ touched=true; return new Uint8Array(); }}));
  await assert.rejects(client.invoke('Read'),/WebSocket transport failed/);
  assert.equal(touched,false);
  assert.equal(peer.signal.aborted,true);
});
