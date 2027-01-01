import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  using System.Threading.Tasks;
  class Worker {
    readonly string name;
    public Worker(string name) { this.name=name; }
    public async Task<int> Wait() {
      int value = await Pause();
      await Task.Yield();
      Record(name);
      return value;
    }
    public async void Fail(int n) {
      await Pause();
      throw new Exception(name + n);
    }
    public void Start() { Fail(1); }
    public async Task StartLater() { Fail(await Task.FromResult(2)); }
  }`;

function worker(session,name) {
  const calls = [], errors = [];
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const entry = session.createWithBindings({
    globals:{Pause:() => pending,Record:value => calls.push(value)},
    onError:error => errors.push(error.message)
  },'Worker',name);
  return {entry,release,calls,errors};
}

test('disposing one entry rejects its unresolved awaits and leaves sibling continuations live', {timeout:3000}, async t => {
  const session = await new CSharpInterpreter().createSessionAsync(source);
  t.after(() => session.dispose());
  const a = worker(session,'A'), b = worker(session,'B');
  const rejected = assert.rejects(a.entry.invoke('Wait'),/disposed/i);
  const next = b.entry.invoke('Wait');
  a.entry.dispose();
  await rejected;
  a.release(1);
  b.release(2);
  assert.equal(await next,2);
  assert.deepEqual(a.calls,[]);
  assert.deepEqual(b.calls,['B']);
});

test('discarded async void errors reach only the originating live entry', async t => {
  const errors = [];
  const session = await new CSharpInterpreter({onError:error => errors.push(error)}).createSessionAsync(source);
  t.after(() => session.dispose());
  const a = worker(session,'A'), b = worker(session,'B');
  a.entry.invoke('Start');
  b.entry.invoke('Start');
  await b.entry.invoke('StartLater');
  a.entry.dispose();
  a.release();
  b.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(a.errors,[]);
  assert.deepEqual(b.errors,['B1','B2']);
  assert.deepEqual(errors,[]);
  await assert.rejects(b.entry.invoke('Fail',3),/B3/);
  assert.deepEqual(b.errors,['B1','B2']);
});

test('entry disposal cancels cooperative sleeps without closing the session', {timeout:3000}, async t => {
  const session = await new CSharpInterpreter({cooperativeSleep:true}).createSessionAsync(`
    using System.Threading;
    class C { public int Run(int ms) { Thread.Sleep(ms); return 42; } }
  `);
  t.after(() => session.dispose());
  const a = session.createWithBindings({},'C'), b = session.createWithBindings({},'C');
  const rejected = assert.rejects(a.invoke('Run',-1),/disposed/i);
  a.dispose();
  await rejected;
  assert.equal(await b.invoke('Run',0),42);
});
