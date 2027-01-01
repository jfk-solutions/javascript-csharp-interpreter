import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {CSharpInterpreter} from '../src/index.js';

async function fixture(t) {
  const reads = [], keys = [];
  function pending(queue,signal) {
    return new Promise(resolve=>queue.push({signal,resolve}));
  }
  const providers = {console:{
    read:signal=>pending(reads,signal),
    readKey:(_,signal)=>pending(keys,signal)
  }};
  const session = await new CSharpInterpreter({providers}).createSessionAsync(`
    using System;
    class Reader {
      public string Line() => Console.ReadLine();
      public char Key() => Console.ReadKey(true).KeyChar;
      public int Character() => Console.In.Read();
      public int Block(char[] data) => Console.In.ReadBlock(data,0,2);
    }
  `);
  t.after(()=>session.dispose());
  const globals = {};
  const create = ()=>session.createWithBindings({globals},'Reader');
  return {reads,keys,session,create};
}

test('disposing one entry releases the console cursor and ignores its late buffer write',async t=>{
  const {reads,create} = await fixture(t);
  const first = create(), second = create();
  const buffer = ['-','-'];
  const rejected = assert.rejects(first.invoke('Block',buffer),/disposed/i);
  const line = second.invoke('Line');
  assert.equal(reads.length,1);
  first.dispose();
  await rejected;
  await setImmediate();
  assert.equal(reads[0].signal.aborted,true);
  assert.equal(reads.length,2);
  assert.equal(reads[1].signal.aborted,false);
  reads[1].resolve('alive\nZ');
  assert.equal(await line,'alive');
  reads[0].resolve('ab');
  await setImmediate();
  assert.deepEqual(buffer,['-','-']);
  assert.equal(await second.invoke('Character'),90);
  assert.equal(reads.length,2);
});

test('canceling a queued entry never overtakes an active read or consumes its buffered text',async t=>{
  const {reads,create} = await fixture(t);
  const first = create(), skipped = create(), last = create();
  const line = first.invoke('Line');
  // Fill the bounded queue. Cancellation must free the slots even while
  // the first entry still waits for the provider.
  const rejected = Array.from({length:255},()=>assert.rejects(skipped.invoke('Line'),/disposed/i));
  skipped.dispose();
  await Promise.all(rejected);
  await setImmediate();
  const next = last.invoke('Line');
  assert.equal(reads.length,1);
  assert.equal(reads[0].signal.aborted,false);
  reads[0].resolve('one\r\ntwo\n');
  assert.equal(await line,'one');
  first.dispose();
  assert.equal(await next,'two');
  assert.equal(reads.length,1);
});

test('key reads abort per entry and session disposal cancels remaining reads',async t=>{
  const {keys,session,create} = await fixture(t);
  const first = create(), second = create();
  const rejected = assert.rejects(first.invoke('Key'),/disposed/i);
  const next = second.invoke('Key');
  assert.equal(keys.length,2);
  assert.equal(keys[0].signal,first.signal);
  assert.equal(keys[1].signal,second.signal);
  first.dispose();
  await rejected;
  assert.equal(keys[0].signal.aborted,true);
  assert.equal(keys[1].signal.aborted,false);
  keys[0].resolve({key:'A',keyChar:'a'});
  keys[1].resolve({key:'B',keyChar:'b'});
  assert.equal(await next,'b');
  const remaining = assert.rejects(second.invoke('Key'),/disposed/i);
  session.dispose();
  await remaining;
  assert.equal(keys[2].signal.aborted,true);
});
