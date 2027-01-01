import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {Duplex} from 'node:stream';
import {setImmediate} from 'node:timers/promises';
import {NodeTcpProvider} from '../src/providers/tcp.js';

const endpoint = {host:'192.0.2.12',port:1234};
const ipv6 = {host:'2001:db8::1',port:2222};
const aborted = {name:'AbortError'};

// Exercise Node's actual stream buffering and callback timing, without
// creating a network socket or consulting the operating system resolver.
class FakeSocket extends Duplex {
  writes = [];
  connect(options) { this.options = options; }
  _read() {}
  _write(bytes,encoding,callback) { this.writes.push({bytes,callback}); }
}

function fixture(options={},allowed=[endpoint]) {
  const sockets = [];
  const provider = new NodeTcpProvider(allowed,{
    ...options,
    createSocket(settings) {
      const socket = new FakeSocket(settings);
      sockets.push(socket);
      return socket;
    }
  });
  async function open(req=endpoint) {
    const pending = provider.connect(req);
    const socket = sockets.at(-1);
    socket.emit('connect');
    return {socket,peer:await pending};
  }
  return {provider,sockets,open};
}

test('TCP checks exact IP/port pairs before creating a stream and snapshots grants',async()=>{
  const entry = {...endpoint};
  const grants = [entry,ipv6];
  const {provider,sockets,open} = fixture({},grants);
  entry.host = '192.0.2.99';
  grants.push({host:ipv6.host,port:endpoint.port});
  for (const host of ['localhost','127.1','0127.0.0.1','[::1]','::1%zone','*','',null]) {
    assert.throws(()=>fixture({},[{...endpoint,host}]),TypeError);
    await assert.rejects(provider.connect({...endpoint,host}),TypeError);
  }
  for (const port of [0,65536,-1,1.5,'1234',NaN]) {
    assert.throws(()=>fixture({},[{...endpoint,port}]),RangeError);
    await assert.rejects(provider.connect({...endpoint,port}),RangeError);
  }
  for (const denied of [entry,grants[2],{...ipv6,host:'2001:DB8::1'},{...ipv6,host:'2001:db8:0:0:0:0:0:1'}])
    await assert.rejects(provider.connect(denied),/not allowed/);
  assert.equal(sockets.length,0);
  for (const target of [endpoint,ipv6]) {
    const {socket,peer} = await open({...target,path:'ignored',lookup:assert.fail});
    assert.deepEqual(socket.options,{...target,family:target===ipv6 ? 6 : 4,autoSelectFamily:false});
    peer.close();
    peer.close();
    assert.equal(socket.destroyed,true);
  }
});

test('TCP returns partial reads, independent bytes and repeated EOF',async()=>{
  const {peer,socket} = await fixture().open();
  assert.deepEqual(await peer.read(0),new Uint8Array());
  const first = peer.read(8);
  await assert.rejects(peer.read(1),/pending/);
  const bytes = Buffer.from([1,2,3]);
  socket.push(bytes);
  const result = await first;
  bytes.fill(0);
  assert.deepEqual(result,Uint8Array.of(1,2,3));
  socket.push(Buffer.from([4,5,6]));
  socket.push(null);
  assert.deepEqual(await peer.read(2),Uint8Array.of(4,5));
  assert.deepEqual(await peer.read(2),Uint8Array.of(6));
  assert.deepEqual(await peer.read(2),new Uint8Array());
  assert.deepEqual(await peer.read(1),new Uint8Array());
  peer.close();
});

test('TCP copies writes and allows one concurrent operation per direction',async()=>{
  const {peer,socket} = await fixture().open();
  const data = Uint8Array.of(4,3,2,1);
  const signal = new AbortController().signal;
  const sending = peer.write(data.subarray(1,3),signal);
  data.fill(0);
  await assert.rejects(peer.write(data),/pending/);
  const receiving = peer.read(3,signal);
  assert.deepEqual([...socket.writes[0].bytes],[3,2]);
  socket.push(Buffer.from([7]));
  assert.deepEqual(await receiving,Uint8Array.of(7));
  socket.writes[0].callback();
  await sending;
  assert.equal(getEventListeners(signal,'abort').length,0);
  await peer.write(new Uint8Array());
  assert.equal(socket.writes.length,1);
  peer.close();
});

test('TCP limits include pending connections and release on cancellation and failed connects',async()=>{
  const {provider,sockets,open} = fixture({maxConnections:1});
  const controller = new AbortController();
  const first = provider.connect({...endpoint,signal:controller.signal});
  await assert.rejects(provider.connect(endpoint),/connection limit/);
  controller.abort();
  await assert.rejects(first,aborted);
  assert.ok(sockets[0].destroyed);
  await assert.rejects(provider.connect({...endpoint,signal:controller.signal}),aborted);
  assert.equal(sockets.length,1);
  const second = provider.connect(endpoint);
  sockets[1].emit('error',new Error('refused'));
  await assert.rejects(second,/refused/);
  const third = provider.connect(endpoint);
  sockets[2].destroy();
  await assert.rejects(third,/closed/);
  const {peer} = await open();
  await assert.rejects(provider.connect(endpoint),/connection limit/);
  peer.close();
});

test('TCP read cancellation leaves stream usable and connect cancellation ends at connect',async()=>{
  const connect = new AbortController();
  const {peer,socket} = await fixture().open({...endpoint,signal:connect.signal});
  assert.equal(getEventListeners(connect.signal,'abort').length,0);
  connect.abort();
  const controller = new AbortController();
  const pending = peer.read(1,controller.signal);
  controller.abort();
  await assert.rejects(pending,aborted);
  await assert.rejects(peer.read(1,controller.signal),aborted);
  await assert.rejects(peer.write(Uint8Array.of(1),controller.signal),aborted);
  assert.equal(socket.writes.length,0);
  socket.push(Buffer.from([9]));
  assert.deepEqual(await peer.read(1),Uint8Array.of(9));
  peer.close();
});

test('TCP write cancellation closes both directions and tolerates a late callback',async()=>{
  const {peer,socket} = await fixture().open();
  const controller = new AbortController();
  const read = peer.read(8);
  const write = peer.write(Uint8Array.of(1),controller.signal);
  controller.abort();
  await Promise.all([assert.rejects(read,aborted),assert.rejects(write,aborted)]);
  assert.ok(socket.destroyed);
  socket.writes[0].callback();
  await setImmediate();
  for (const event of ['readable','connect','error','end','close']) assert.equal(socket.listenerCount(event),0);
});

test('TCP validation and receive limits apply before copying bytes',async()=>{
  assert.throws(()=>fixture({},[]),TypeError);
  for (const options of [{maxBufferBytes:0},{maxBufferBytes:1048577},{maxConnections:129},{maxConnections:0}])
    assert.throws(()=>fixture(options),RangeError);
  const {peer,socket} = await fixture({maxBufferBytes:4}).open();
  for (const size of [-1,0.5,NaN,5]) await assert.rejects(peer.read(size),RangeError);
  await assert.rejects(peer.write(new Uint8Array(5)),RangeError);
  await assert.rejects(peer.write([1,2]),TypeError);
  assert.equal(socket.writes.length,0);
  const read = peer.read(4);
  socket.push(Buffer.alloc(5));
  await assert.rejects(read,/receive buffer limit/);
  assert.ok(socket.destroyed);
});

test('TCP close and socket errors settle pending work and remove abort listeners',async()=>{
  for (const fail of [false,true]) {
    const {peer,socket} = await fixture().open();
    const signal = new AbortController().signal;
    const read = peer.read(1,signal);
    const write = peer.write(Uint8Array.of(2),signal);
    if (fail) socket.writes[0].callback(new Error('send failed'));
    else peer.close();
    const reason = fail ? /send failed/ : /closed/;
    await Promise.all([assert.rejects(read,reason),assert.rejects(write,reason)]);
    assert.equal(getEventListeners(signal,'abort').length,0);
    await assert.rejects(peer.read(1),reason);
    await assert.rejects(peer.write(Uint8Array.of(3)),reason);
    assert.ok(socket.destroyed);
  }
});
