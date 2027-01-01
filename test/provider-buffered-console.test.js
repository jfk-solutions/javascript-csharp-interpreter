import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { CSharpInterpreter } from '../src/index.js';
import { BufferedConsoleProvider } from '../src/providers/index.js';

test('buffered console preserves chunk boundaries and drains before EOF', async () => {
  const input = new BufferedConsoleProvider();
  for (const text of ['one\r','\n','two','', 'three']) input.push(text);
  input.close();
  input.close();
  for (const expected of ['one\r','\n','two','three',null,null]) assert.equal(await input.read(),expected);
  assert.throws(() => input.push('late'), /closed/);
});

test('aborted reads release listeners without consuming subsequent input', async () => {
  const input = new BufferedConsoleProvider();
  const a = new AbortController(), b = new AbortController();
  const first = input.read(a.signal);
  const second = input.read(b.signal);
  const third = input.read(a.signal);
  b.abort();
  await assert.rejects(second, {name:'AbortError'});
  input.push('');
  input.push('a');
  assert.equal(await first,'a');
  assert.equal(getEventListeners(a.signal,'abort').length,1);
  assert.equal(getEventListeners(b.signal,'abort').length,0);
  input.push('b');
  input.push('c');
  await assert.rejects(input.read(b.signal), {name:'AbortError'});
  assert.equal(await third,'b');
  assert.equal(await input.read(),'c');
  assert.equal(getEventListeners(a.signal,'abort').length,0);
});

test('closing console input releases all pending reads and leaves output available', async () => {
  const output = [];
  const input = new BufferedConsoleProvider({write: text => output.push(text)});
  const {signal} = new AbortController();
  const pending = [input.read(signal),input.read(signal)];
  input.close();
  assert.deepEqual(await Promise.all(pending),[null,null]);
  assert.equal(getEventListeners(signal,'abort').length,0);
  input.writeError('error');
  assert.deepEqual(output,['error']);
});

test('buffered console limits UTF-16 input atomically, including immediate deliveries', async () => {
  for (const maxBufferLength of [0,-1,1.5,Infinity])
    assert.throws(() => new BufferedConsoleProvider({maxBufferLength}),RangeError);
  assert.throws(() => new BufferedConsoleProvider({writeError:42}), TypeError);
  const input = new BufferedConsoleProvider({maxBufferLength:3});
  assert.throws(() => input.push(1),TypeError);
  input.push('🙂');
  assert.throws(() => input.push('ab'),RangeError);
  input.push('a');
  assert.equal(await input.read(),'🙂');
  input.push('bc');
  assert.equal(await input.read(),'a');
  assert.equal(await input.read(),'bc');
  const pending = input.read();
  assert.throws(() => input.push('abcd'),RangeError);
  input.push('abc');
  assert.equal(await pending,'abc');
});

test('waiting readers are bounded and delivery releases capacity', async () => {
  const input = new BufferedConsoleProvider();
  const pending = Array.from({length:256}, () => input.read());
  await assert.rejects(input.read(),RangeError);
  input.push('first');
  assert.equal(await pending.shift(),'first');
  pending.push(input.read());
  input.close();
  assert.ok((await Promise.all(pending)).every(value => value===null));
});

test('console provider routes script output and errors to separate callbacks', async t => {
  const out = [], err = [];
  const provider = new BufferedConsoleProvider({write:text => out.push(text),writeError:text => err.push(text)});
  const app = await new CSharpInterpreter({providers:{console:provider}}).createAsync(`
    using System;
    class C { public void Run() { Console.Write("ok"); Console.Error.Write("warning"); } }
  `,'C');
  t.after(() => app.dispose());
  app.invoke('Run');
  assert.deepEqual(out,['ok']);
  assert.deepEqual(err,['warning']);
});
