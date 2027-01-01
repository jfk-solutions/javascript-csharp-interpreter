import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {PassThrough,Readable} from 'node:stream';
import test from 'node:test';
import {CSharpInterpreter} from '../src/index.js';
import {NodeConsoleProvider} from '@jfk-solutions/javascript-csharp-interpreter/providers/node';

test('Node console uses only explicitly supplied streams',async ()=>{
  const provider = new NodeConsoleProvider();
  assert.equal(await provider.read(),null);
  provider.write('discard');
  provider.writeError('discard');
  provider.dispose();
  assert.throws(()=>new NodeConsoleProvider({input:{}}),/input stream/);
  assert.throws(()=>new NodeConsoleProvider({output:()=>{}}),/writable/);
  assert.throws(()=>new NodeConsoleProvider({error:{}}),/writable/);
});

test('Node readable input preserves CRLF and split UTF-8 across chunks',async ()=>{
  const input = Readable.from([Buffer.from([0xc3]),Buffer.from([0xa9,13]),'\nnext\n']);
  const before = listeners(input);
  const provider = new NodeConsoleProvider({input});
  const chunks = [];
  for (let text; (text = await provider.read()) !== null;) chunks.push(text);
  assert.equal(chunks.join(''),'é\r\nnext\n');
  assert.deepEqual(listeners(input),before);
  provider.dispose();
});

test('script reads split UTF-8 input and writes to separate host-owned streams',async t=>{
  const input = Readable.from([Buffer.from([0xc3]),Buffer.from([0xa9,13]),'\nnext\n']);
  const output = new PassThrough(), error = new PassThrough();
  const provider = new NodeConsoleProvider({input,output,error});
  const app = await new CSharpInterpreter({providers:{console:provider}}).createAsync(`
    using System;
    class Probe {
      public int Run() {
        Console.Write(Console.ReadLine());
        Console.Error.Write(Console.ReadLine());
        return Console.Read();
      }
    }`,'Probe');
  t.after(()=>{ app.dispose(); provider.dispose(); });
  assert.equal(await app.invoke('Run'),-1);
  assert.equal(output.read().toString(),'é');
  assert.equal(error.read().toString(),'next');
  provider.dispose();
  assert.equal(output.writable,true);
  assert.equal(error.writable,true);
});

const listeners = input=>['readable','end','close','error'].map(name=>input.listenerCount(name));
test('abort, completion and disposal detach Node input listeners without closing the stream',async ()=>{
  const input = new PassThrough();
  const provider = new NodeConsoleProvider({input});
  const before = listeners(input);
  const controller = new AbortController();
  const pending = provider.read(controller.signal);
  await assert.rejects(provider.read(),/already pending/);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(provider.read(controller.signal),{name:'AbortError'});
  assert.deepEqual(listeners(input),before);
  const signal = new AbortController().signal;
  const next = provider.read(signal);
  input.write('reused');
  assert.equal(await next,'reused');
  assert.deepEqual(listeners(input),before);
  assert.equal(getEventListeners(signal,'abort').length,0);
  const last = provider.read(signal);
  provider.dispose();
  provider.dispose();
  await assert.rejects(last,{name:'AbortError'});
  await assert.rejects(provider.read(),/disposed/);
  assert.deepEqual(listeners(input),before);
  assert.equal(getEventListeners(signal,'abort').length,0);
  assert.equal(input.destroyed,false);
  input.destroy();
});

test('Node console releases listeners after an input error',async ()=>{
  const input = new PassThrough();
  const provider = new NodeConsoleProvider({input});
  const before = listeners(input);
  const pending = provider.read();
  input.destroy(new Error('input failed'));
  await assert.rejects(pending,/input failed/);
  assert.deepEqual(listeners(input),before);
  provider.dispose();
  const failing = new Readable({read(){ this.destroy(new Error('sync failure')); }});
  const other = new NodeConsoleProvider({input:failing});
  await assert.rejects(other.read(),/sync failure/);
  assert.deepEqual(listeners(failing),[0,0,0,0]);
  other.dispose();
});

test('generic iterators retain a canceled pull and flush incomplete UTF-8 at EOF',async ()=>{
  const gate = Promise.withResolvers();
  async function* input() {
    yield await gate.promise;
    yield Uint8Array.of(0xf0,0x9f);
    yield Uint8Array.of(0x99,0x82);
    yield Uint8Array.of(0xe2);
  }
  const provider = new NodeConsoleProvider({input:input()});
  const controller = new AbortController();
  const pending = provider.read(controller.signal);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  gate.resolve('first');
  assert.equal(await provider.read(),'first');
  assert.equal(await provider.read(),'🙂');
  assert.equal(await provider.read(),'�');
  assert.equal(await provider.read(),null);
  assert.equal(await provider.read(),null);
  provider.dispose();
});
