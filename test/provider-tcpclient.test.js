import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source=`
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
class Client {
  TcpClient client=new TcpClient();
  static TcpClient shared;
  public void Share() => shared=client;
  public async Task<int> Borrow() => await shared.GetStream().ReadAsync(target,0,1);
  CancellationTokenSource stop=new CancellationTokenSource();
  byte[] target=new byte[]{10,20,30,40};
  public async Task Connect() => await client.ConnectAsync(IPAddress.Loopback,1234,stop.Token);
  public bool Connected()=>client.Connected;
  public async Task<string> RoundTrip() {
    using var c=new TcpClient();
    await c.ConnectAsync("example",4321);
    using var stream=c.GetStream();
    byte[] data={0,42,255,1};
    var pending=stream.WriteAsync(data,1,2);
    data[2]=17;
    await pending;
    int n=await stream.ReadAsync(target,1,2);
    return $"{n}/{data[1]}/{target[0]}/{target[1]}/{target[2]}/{target[3]}";
  }
  public async Task<int> Read() => await client.GetStream().ReadAsync(target,stop.Token);
  public async Task<int> ReadAgain() => await client.GetStream().ReadAsync(target,0,target.Length);
  public async Task<int> ReadMany() => await client.GetStream().ReadAsync(new byte[512]);
  public async Task Write() => await client.GetStream().WriteAsync(target,stop.Token);
  public int First() => target[0];
  public void Cancel()=>stop.Cancel();
  public void Close()=>client.Close();
  public async Task<bool> Refused() {
    try { await Connect(); }
    catch (SocketException) { return !client.Connected; }
    return false;
  }
  public async Task<bool> Cancelled() {
    try { await Read(); }
    catch (OperationCanceledException) { return true; }
    return false;
  }
  public async Task<bool> BadInput() {
    try { await client.GetStream().ReadAsync(target,0,1); }
    catch (IOException) { return true; }
    return false;
  }
}`;

async function create(t,connect,options={}) {
  const engine=new CSharpInterpreter({...options,...(connect && {providers:{tcp:{connect}}})});
  const app=await engine.createAsync(source,'Client');
  t.after(()=>app.dispose());
  return app;
}

test('TCP provider copies slices, returns partial reads and closes a shared peer once',async t=>{
  let endpoint,request,closes=0;
  const app=await create(t,async address=>{
    endpoint=address;
    return {
      async write(bytes) { await Promise.resolve(); request=bytes.slice(); bytes[0]=0; },
      async read(count) { return new Uint8Array([99]).slice(0,count); },
      close() { closes++; }
    };
  });
  assert.equal(await app.invoke('RoundTrip'),'1/42/10/99/30/40');
  assert.equal(endpoint.host,'example');
  assert.equal(endpoint.port,4321);
  assert.equal(Object.isFrozen(endpoint),true);
  assert.equal(endpoint.signal instanceof AbortSignal,true);
  assert.deepEqual(request,Uint8Array.of(42,255));
  assert.equal(closes,1);
});

test('virtual TCP also supports await without an asynchronous provider',async t=>{
  const app=await create(t,null,{virtualTcp:()=>({write:bytes=>bytes})});
  assert.equal(await app.invoke('RoundTrip'),'2/42/10/42/255/40');
});

test('TCP cancellation aborts only the read and ignores late bytes',async t=>{
  let signal,send,endpoint;
  const app=await create(t,async address=>{
    endpoint=address;
    return {
      read(count,abort) {
        signal=abort;
        if (send) return Promise.resolve(Uint8Array.of(27));
        return new Promise(resolve=>{send=resolve;});
      },
      async write(){},close(){}
    };
  });
  await app.invoke('Connect');
  assert.equal(endpoint.host,'127.0.0.1');
  const pending=app.invoke('Cancelled');
  app.invoke('Cancel');
  assert.equal(await pending,true);
  assert.equal(signal.aborted,true);
  send(Uint8Array.of(73));
  await Promise.resolve();
  assert.equal(app.invoke('First'),10);
  assert.equal(await app.invoke('ReadAgain'),1);
  assert.equal(app.invoke('First'),27);
});

test('TCP disposal cancels a pending connection and releases late peers',async t=>{
  let signal,open,closes=0;
  const app=await create(t,address=>{
    signal=address.signal;
    return new Promise(resolve=>{open=resolve;});
  });
  const pending=app.invoke('Connect');
  app.invoke('Close');
  await assert.rejects(pending,/closed/);
  assert.equal(signal.aborted,true);
  open({close(){closes++;},async read(){},async write(){}});
  await Promise.resolve();
  assert.equal(closes,1);
  assert.equal(app.invoke('Connected'),false);
});

test('disposing an entry releases its late TCP peer without closing a connected sibling',async t=>{
  const late=Promise.withResolvers();
  let pendingSignal,earlyCloses=0,lateCloses=0;
  const tcp={connect({signal}) {
    if (!pendingSignal) { pendingSignal=signal; return late.promise; }
    return Promise.resolve({
      async read(){ return Uint8Array.of(9); },async write(){},close(){ earlyCloses++; }
    });
  }};
  const session=await new CSharpInterpreter({providers:{tcp}}).createSessionAsync(source);
  t.after(()=>session.dispose());
  const first=session.createWithBindings({},'Client'),second=session.create('Client');
  const pending=first.invoke('Connect');
  await second.invoke('Connect');
  first.dispose();
  assert.equal(pendingSignal.aborted,true);
  await assert.rejects(pending,/disposed|closed/i);
  late.resolve({async read(){},async write(){},close(){ lateCloses++; }});
  await Promise.resolve();
  assert.equal(lateCloses,1);
  assert.equal(earlyCloses,0);
  assert.equal(await second.invoke('ReadAgain'),1);
  assert.equal(second.invoke('First'),9);
  session.dispose();
  assert.equal(lateCloses,1);
  assert.equal(earlyCloses,1);
});

test('entry disposal aborts pending TCP reads and writes and closes the peer once',async t=>{
  let closes=0;
  const signals=[];
  const stall=(_,signal)=>{ signals.push(signal); return new Promise(()=>{}); };
  const tcp={async connect(){ return {read:stall,write:stall,close(){ closes++; }}; }};
  const session=await new CSharpInterpreter({providers:{tcp}}).createSessionAsync(source);
  t.after(()=>session.dispose());
  const entry=session.create('Client');
  await entry.invoke('Connect');
  const reading=entry.invoke('Read'),writing=entry.invoke('Write');
  assert.equal(signals.length,2);
  entry.dispose();
  assert.ok(signals.every(signal=>signal.aborted));
  await Promise.all([assert.rejects(reading,/disposed|closed/i),assert.rejects(writing,/disposed|closed/i)]);
  assert.equal(closes,1);
  session.dispose();
  assert.equal(closes,1);
});

test('disposing a borrowing entry cancels its TCP read but leaves the owner connected',async t=>{
  let pendingSignal,closes=0;
  const late=Promise.withResolvers();
  const tcp={async connect(){
    return {
      read(count,signal) {
        if (pendingSignal) return Promise.resolve(Uint8Array.of(71));
        pendingSignal=signal;
        return late.promise;
      },
      async write(){},close(){ closes++; }
    };
  }};
  const session=await new CSharpInterpreter({providers:{tcp}}).createSessionAsync(source);
  t.after(()=>session.dispose());
  const owner=session.create('Client'),borrower=session.create('Client');
  await owner.invoke('Connect');
  owner.invoke('Share');
  const pending=borrower.invoke('Borrow');
  borrower.dispose();
  assert.equal(pendingSignal.aborted,true);
  await assert.rejects(pending,/disposed|closed/i);
  assert.equal(closes,0);
  assert.equal(await owner.invoke('ReadAgain'),1);
  late.resolve(Uint8Array.of(99));
  await Promise.resolve();
  assert.equal(owner.invoke('First'),71);
  assert.equal(owner.invoke('Connected'),true);
  owner.dispose();
  assert.equal(closes,1);
});

test('TCP maps failures to CLR exceptions and rejects responses larger than the requested range',async t=>{
  let refused=true;
  const app=await create(t,async ()=>{
    if (refused) throw Error('private host detail');
    return {async read(){return Uint8Array.of(1,2);},async write(){throw Error('private host detail');},close(){}};
  });
  assert.equal(await app.invoke('Refused'),true);
  refused=false;
  await app.invoke('Connect');
  assert.equal(await app.invoke('BadInput'),true);
  assert.equal(app.invoke('First'),10);
  await assert.rejects(app.invoke('Write'),/TCP stream operation failed/);
});

test('TCP permits one read and one write in flight, disposing both even if a provider stalls',async t=>{
  const signals=[];
  let closed=0;
  const stall=(_,signal)=>{ signals.push(signal); return new Promise(()=>{}); };
  const app=await create(t,async ()=>({read:stall,write:stall,close(){closed++;}}));
  await app.invoke('Connect');
  const read=app.invoke('Read');
  const write=app.invoke('Write');
  await assert.rejects(app.invoke('ReadAgain'),/already pending/);
  assert.equal(signals.length,2);
  app.invoke('Close');
  await Promise.all([assert.rejects(read,/closed/),assert.rejects(write,/closed/)]);
  assert.equal(signals.every(signal=>signal.aborted),true);
  assert.equal(closed,1);
});

test('TCP provider reads retain the caller step budget and malformed peers expose no getters',async t=>{
  let accessed=false;
  const bad=await create(t,async ()=>({
    get read(){ accessed=true; },get close(){ accessed=true; }
  }));
  assert.equal(await bad.invoke('Refused'),true);
  assert.equal(accessed,false);
  const limited=await create(t,async ()=>({
    async read(count){ return new Uint8Array(count); },async write(){},close(){}
  }),{maxSteps:150});
  await limited.invoke('Connect');
  await assert.rejects(limited.invoke('ReadMany'),/Step limit/);
});
