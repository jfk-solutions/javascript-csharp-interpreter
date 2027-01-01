import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const source = `
  using System;
  using System.Timers;
  class Clock {
    static Timer shared;
    Timer timer = new Timer(5);
    public void Start() {
      timer.Elapsed += (sender, args) => Record(Owner);
      timer.Start();
    }
    public void Publish() {
      shared = timer;
      shared.Elapsed += (sender, args) => Record(Owner);
    }
    public void StartShared() => shared.Start();
    public bool SharedActive() => shared.Enabled;
    public void Fail() {
      timer.Elapsed += (sender, args) => { throw new Exception(Owner); };
      timer.Start();
    }
    public void Pending() {
      var one = new Timer(5) { AutoReset = false };
      one.Elapsed += async (sender, args) => {
        Record(Owner);
        await Wait();
        throw new Exception("late");
      };
      one.Start();
    }
  }`;

async function setup(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const calls = [], errors = [], gate = Promise.withResolvers();
  const session = await new CSharpInterpreter({
    globals:{Record:name=>calls.push(name),Wait:()=>gate.promise},
    onError:error=>errors.push(error.message)
  }).createSessionAsync(source);
  t.after(()=>{ session.dispose(); gate.resolve(); });
  const create = (Owner,onError)=>session.createWithBindings({globals:{Owner},onError},'Clock');
  return {create,calls,errors,gate,session};
}

test('disposing one entry cancels only its timers and preserves other entries',async t=>{
  const {create,calls,errors,session} = await setup(t);
  const first = create('first'), second = create('second');
  first.invoke('Start');
  second.invoke('Start');
  t.mock.timers.tick(5);
  assert.deepEqual(calls,['first','second']);
  first.dispose();
  t.mock.timers.tick(5);
  assert.deepEqual(calls,['first','second','second']);
  session.dispose();
  t.mock.timers.tick(5);
  assert.equal(calls.length,3);
  assert.deepEqual(errors,[]);
});

test('timer lifetime follows construction even when a sibling starts the timer',async t=>{
  const {create,calls} = await setup(t);
  const owner = create('owner'), caller = create('caller');
  owner.invoke('Publish');
  caller.invoke('StartShared');
  t.mock.timers.tick(5);
  assert.deepEqual(calls,['owner']);
  owner.dispose();
  assert.equal(caller.invoke('SharedActive'),false);
  assert.throws(()=>caller.invoke('StartShared'),/disposed/i);
  t.mock.timers.tick(5);
  assert.deepEqual(calls,['owner']);
});

test('timer failures use the owning error handler or the session fallback',async t=>{
  const {create,errors} = await setup(t);
  const local = [];
  create('private',error=>local.push(error.message)).invoke('Fail');
  create('fallback').invoke('Fail');
  t.mock.timers.tick(5);
  assert.deepEqual(local,['private']);
  assert.deepEqual(errors,['fallback']);
});

test('disposed entries release outstanding one-shot capacity and suppress late errors',async t=>{
  const {create,calls,errors,gate} = await setup(t);
  const first = create('held',error=>errors.push(error.message)), second = create('live');
  for (let i=0;i<16;i++) first.invoke('Pending');
  assert.throws(()=>second.invoke('Start'),/timer limit/);
  t.mock.timers.tick(5);
  assert.deepEqual(calls,Array(16).fill('held'));
  first.dispose();
  const next = create('new');
  next.invoke('Start');
  t.mock.timers.tick(5);
  assert.equal(calls.at(-1),'new');
  gate.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,[]);
});
