import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source=`
using System;
using System.Net;
using System.Net.Sockets;
class Fixture {
  TcpClient c = new TcpClient();
  public string Roundtrip() {
    c.ReceiveTimeout=100;
    c.Connect(IPAddress.Loopback, 88);
    var s = c.GetStream();
    s.WriteTimeout=200;
    var request = new byte[] { 9, 2, 3, 9 };
    s.Write(request, 1, 2);
    s.Flush();
    var dest = new byte[5];
    int n = s.Read(dest, 1, 3);
    int left = c.Available;
    int tail = s.ReadByte();
    int eof = s.Read(dest,0,1);
    return $"{n}/{request[1]}/{dest[0]}/{dest[1]}/{dest[2]}/{dest[3]}/{left}/{tail}/{eof}/{s.ReadTimeout}/{c.SendTimeout}";
  }
  public bool Deferred() {
    var r = c.BeginConnect("demo",80,null,"state");
    if (!r.AsyncWaitHandle.WaitOne(TimeSpan.FromSeconds(1))) return false;
    c.EndConnect(r);
    return c.Connected && r.IsCompleted && (string)r.AsyncState=="state";
  }
  public int Once() {
    using var client = new TcpClient("demo",80);
    return client.GetStream().ReadByte();
  }
  public bool Refused() {
    try { c.Connect("unknown",80); return false; }
    catch (SocketException) { return !c.Connected; }
  }
  public void Closed() { var s=c.GetStream(); c.Close(); s.ReadByte(); }
  public void OutOfRange() => c.GetStream().Write(new byte[1],1,1);
  public int Next() => c.GetStream().ReadByte();
  public void Send() => c.GetStream().WriteByte(1);
  public void Fake(object host) => c.Connect(host,12);
  public void Unconnected() => c.GetStream();
  public void InvalidPort() => c.Connect("demo",65536);
  public void Double() { var r=c.BeginConnect("demo",80,null,null); c.EndConnect(r); c.EndConnect(r); }
}`;

async function create(t,virtualTcp,options={}) {
  const script=await new CSharpInterpreter({virtualTcp,...options}).createAsync(source,'Fixture');
  t.after(()=>script.dispose());
  return script;
}

test('virtual TCP copies byte slices, concatenates queued replies and shares timeout settings',async t=>{
  let writes=0;
  const script=await create(t,endpoint=>{
    assert.ok(Object.isFrozen(endpoint));
    assert.deepEqual(endpoint,{host:'127.0.0.1',port:88});
    return {initial:[1],write(bytes){
      writes++;
      assert.deepEqual(bytes,Uint8Array.of(2,3));
      bytes[0]=99;
      return Uint8Array.of(4,5,6);
    }};
  });
  assert.equal(script.invoke('Roundtrip'),'3/2/0/1/4/5/1/6/0/100/200');
  assert.throws(()=>script.invoke('OutOfRange'),/Range exceeds/);
  assert.equal(writes,1);
  assert.throws(()=>script.invoke('Closed'),/closed/);
});

test('completed virtual BeginConnect exposes a single-use result and local connection state',async t=>{
  const initial=[65];
  const script=await create(t,()=>({initial}));
  assert.equal(script.invoke('Deferred'),true);
  initial[0]=90;
  assert.equal(script.invoke('Next'),65);
  assert.equal(script.invoke('Next'),-1);
  assert.throws(()=>script.invoke('Send'),/does not accept writes/);
  const other=await create(t,()=>({}));
  assert.throws(()=>other.invoke('Double'),/Invalid TCP connection result/);
});

test('unmounted and rejected endpoints never resolve names or coerce host wrappers',async t=>{
  const offline=await create(t);
  assert.throws(()=>offline.invoke('Once'),/requires virtualTcp/);
  assert.throws(()=>offline.invoke('Unconnected'),/not connected/);
  let calls=0;
  const denied=await create(t,()=>{calls++;return null;});
  assert.equal(denied.invoke('Refused'),true);
  assert.throws(()=>denied.invoke('InvalidPort'),/Invalid port/);
  assert.throws(()=>denied.invoke('Fake',{ToString(){calls++;}}),/Invalid virtual host/);
  assert.equal(calls,1);
});

test('responses require bounded byte data and charge the interpreter budget',async t=>{
  let touched=false;
  for (const [peer,error] of [
    [{initial:[256]},/Expected a byte/],
    [{initial:new Uint8Array(1048577)},/response limit/],
    [{get initial(){touched=true;}},/Expected virtual TCP data/],
    [{initial:Object.defineProperty([0],0,{get(){touched=true;}})},/Expected a byte/],
    [{initial:new Uint8Array(512)},/step limit/i]
  ]) {
    const app=await create(t,()=>peer,{maxSteps:150});
    assert.throws(()=>app.invoke('Once'),error);
  }
  assert.equal(touched,false);
});

test('disposed clients release their slots in a long-lived session',async t=>{
  const app=await create(t,()=>({initial:[8]}));
  for (let i=0;i<140;i++) assert.equal(app.invoke('Once'),8);
});
