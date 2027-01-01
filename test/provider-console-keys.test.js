import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

async function fixture(t,console,members) {
  const app = await new CSharpInterpreter({providers:{console}}).createAsync(`
    using System;
    using System.IO;
    class App { ${members} }
  `);
  t.after(()=>app.dispose());
  return app;
}

test('ReadKey passes intercept to the provider and exposes typed keys and modifier flags',async t=>{
  const calls = [], writes = [];
  const provider = {
    write(text) { writes.push(text); },
    keyAvailable() { return calls.length < 2; },
    readKey(intercept,signal) {
      calls.push({intercept,signal,receiver:this});
      return intercept
        ? Promise.resolve({key:'LeftArrow',keyChar:'\0',control:true})
        : {key:'A',keyChar:'A',shift:true,alt:true};
    }
  };
  const app = await fixture(t,provider,`
    public bool Available() => Console.KeyAvailable;
    public bool Keys() {
      ConsoleKeyInfo first = Console.ReadKey();
      var second = Console.ReadKey(true);
      return first.Key == ConsoleKey.A && first.KeyChar == 'A' &&
        first.Modifiers == (ConsoleModifiers.Alt | ConsoleModifiers.Shift) &&
        second.Key == ConsoleKey.LeftArrow && second.KeyChar == '\\0' &&
        second.Modifiers == ConsoleModifiers.Control;
    }
  `);
  assert.equal(app.invoke('Available'),true);
  assert.equal(await app.invoke('Keys'),true);
  assert.equal(app.invoke('Available'),false);
  assert.deepEqual(calls.map(c=>c.intercept),[false,true]);
  assert.ok(calls.every(c=>c.receiver===provider && c.signal instanceof AbortSignal && !c.signal.aborted));
  assert.deepEqual(writes,[]);
});

test('disposal interrupts ReadKey and ignores a late key event',async t=>{
  let signal, reply;
  const writes = [];
  const app = await fixture(t,{
    write(text) { writes.push(text); },
    readKey(_,abort) {
      signal = abort;
      return new Promise(resolve=>{ reply = resolve; });
    }
  },`
    public void Key() { Console.ReadKey(true); Console.Write("key"); }
  `);
  const pending = app.invoke('Key');
  assert.ok(pending instanceof Promise);
  assert.equal(signal.aborted,false);
  app.dispose();
  await assert.rejects(pending,/disposed/i);
  assert.equal(signal.aborted,true);
  reply({key:'B',keyChar:'b'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes,[]);
});

test('disposal rejects queued text reads without starting another provider call',async t=>{
  let calls = 0, reply;
  const app = await fixture(t,{
    read() {
      calls++;
      return new Promise(resolve=>{ reply = resolve; });
    }
  },`
    public int First() => Console.Read();
    public string Next() => Console.ReadLine();
  `);
  const first = app.invoke('First');
  const next = app.invoke('Next');
  const rejected = [first,next].map(read=>assert.rejects(read,/disposed/i));
  assert.equal(calls,1);
  app.dispose();
  await Promise.all(rejected);
  reply('a');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);
});

test('console text callbacks must return strings or null without coercion',async t=>{
  let coerced = false;
  const invalid = {toString() { coerced = true; return 'unexpected'; }};
  for (const provider of [{read:()=>invalid},{readLine:async()=>invalid}]) {
    const app = await fixture(t,provider,'public string Line() => Console.ReadLine();');
    await assert.rejects(async()=>app.invoke('Line'),TypeError);
  }
  assert.equal(coerced,false);
});

test('malformed provider keys do not expose getters or coerce host data',async t=>{
  let value, accessed = false;
  const app = await fixture(t,{
    write() {}, readKey:()=>value, keyAvailable:()=>value
  },`
    public char Key() => Console.ReadKey(true).KeyChar;
    public bool Available() => Console.KeyAvailable;
  `);
  for (value of [
    null, 'A', {}, {key:'NoSuchKey',keyChar:'A'}, {key:'A',keyChar:'ab'},
    {key:'A',keyChar:'A',shift:1}, {key:'A',get keyChar(){ accessed=true; return 'A'; }},
    Promise.resolve({key:'A',keyChar:1})
  ]) await assert.rejects(async()=>app.invoke('Key'),TypeError);
  value = 1;
  assert.throws(()=>app.invoke('Available'),TypeError);
  assert.equal(accessed,false);
  value = {key:'B',keyChar:'b'};
  assert.equal(await app.invoke('Key'),'b');
});

test('console provider errors are catchable without leaking host details',async t=>{
  let attempts = 0;
  const app = await fixture(t,{
    write() {},
    readKey() {
      if (++attempts===1) throw new Error('private sync failure');
      if (attempts===2) return Promise.reject(new Error('private async failure'));
      return {key:'C',keyChar:'c'};
    }
  },`
    public string Run() {
      try { return Console.ReadKey(true).KeyChar.ToString(); }
      catch (IOException e) { return "caught " + e.Message; }
    }
  `);
  for (let i=0;i<2;i++) {
    const message = await app.invoke('Run');
    assert.match(message,/^caught /);
    assert.doesNotMatch(message,/private/);
  }
  assert.equal(await app.invoke('Run'),'c');
});
