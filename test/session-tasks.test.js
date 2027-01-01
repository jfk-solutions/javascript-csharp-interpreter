import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const turn = ()=>new Promise(resolve=>setImmediate(resolve));

async function setup(t,methods,options={}) {
  const session = await new CSharpInterpreter(options).createSessionAsync(`
    using System;
    using System.Threading;
    using System.Threading.Tasks;
    class Entry { ${methods} }
  `);
  t.after(()=>session.dispose());
  return session;
}

test('entry disposal rejects indefinite delays and immediately recycles the timer budget',async t=>{
  const session = await setup(t,`
    public Task Delay(int n) => Task.Delay(n);
    public void Fill() { for (int i=0;i<63;i++) Task.Delay(-1); }
  `);
  const first = session.create('Entry'), second = session.create('Entry');
  const wait = first.invoke('Delay',-1);
  first.invoke('Fill');
  assert.throws(()=>second.invoke('Delay',1),/timer limit/);
  first.dispose();
  const active = second.invoke('Delay',1);
  await assert.rejects(wait,/disposed/i);
  await active;
  const pending = second.invoke('Delay',-1);
  session.dispose();
  await assert.rejects(pending,/disposed/i);
});

test('Task.Run suppresses queued work and rejects in-flight host waits only for the disposed entry',async t=>{
  const events = [], started = Promise.withResolvers(), gate = Promise.withResolvers();
  const session = await setup(t,`
    public Task Queue() => Task.Run(() => Record(Owner));
    public Task Hold() => Task.Run(() => Block());
  `,{globals:{Record:name=>events.push(name),Block(){ started.resolve(); return gate.promise; }}});
  const first = session.createWithGlobals({Owner:'one'},'Entry');
  const second = session.createWithGlobals({Owner:'two'},'Entry');
  const active = first.invoke('Hold');
  await started.promise;
  const skipped = first.invoke('Queue'), queued = second.invoke('Queue');
  first.dispose();
  await Promise.all([assert.rejects(active,/disposed/i),assert.rejects(skipped,/disposed/i),queued]);
  gate.resolve();
  await turn();
  assert.deepEqual(events,['two']);
});

test('discarded async void and awaiter failures use the registering entry error handler',async t=>{
  const fallback = [], local = [], disposed = [];
  const session = await setup(t,`
    async void Fail() { await Task.Yield(); throw new Exception(Owner + "-void"); }
    public void Start() {
      Fail();
      Task.CompletedTask.GetAwaiter().OnCompleted(() => { throw new Exception(Owner + "-callback"); });
    }
  `,{onError:error=>fallback.push(error.message)});
  const make = (Owner,errors)=>session.createWithBindings({
    globals:{Owner},onError:error=>errors.push(error.message)
  },'Entry');
  const first = make('one',local), removed = make('gone',disposed);
  first.invoke('Start');
  removed.invoke('Start');
  session.createWithGlobals({Owner:'two'},'Entry').invoke('Start');
  removed.dispose();
  await turn();
  assert.deepEqual(local.sort(),['one-callback','one-void']);
  assert.deepEqual(fallback.sort(),['two-callback','two-void']);
  assert.deepEqual(disposed,[]);
});

test('disposed waits detach from a shared completion source without canceling its owner',async t=>{
  const events = [];
  const session = await setup(t,`
    static TaskCompletionSource<int> shared;
    public void Init() => shared = new TaskCompletionSource<int>();
    public Task<int> Wait() {
      shared.Task.GetAwaiter().UnsafeOnCompleted(() => Record(Owner));
      return shared.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }
    public void Finish() => shared.SetResult(42);
  `,{globals:{Record:name=>events.push(name)}});
  const first = session.createWithGlobals({Owner:'one'},'Entry');
  const second = session.createWithGlobals({Owner:'two'},'Entry');
  second.invoke('Init');
  const wait = first.invoke('Wait'), active = second.invoke('Wait');
  first.dispose();
  await assert.rejects(wait,/disposed/i);
  second.invoke('Finish');
  assert.equal(await active,42);
  await turn();
  assert.deepEqual(events,['two']);
});

test('disposing a WhenEach producer rejects an active move in another live entry',async t=>{
  const session = await setup(t,`
    static System.Collections.Generic.IAsyncEnumerable<Task> sequence;
    public void Publish() => sequence = Task.WhenEach(HostTask());
    public ValueTask<bool> Move() => sequence.GetAsyncEnumerator().MoveNextAsync();
    public int Alive() => 9;
  `,{globals:{HostTask:()=>new Promise(()=>{})}});
  const producer = session.create('Entry'), consumer = session.create('Entry');
  producer.invoke('Publish');
  const pending = consumer.invoke('Move');
  producer.dispose();
  await assert.rejects(pending,/disposed/i);
  assert.equal(consumer.invoke('Alive'),9);
});

test('entry disposal releases cancellation timers and indefinite cooperative sleeps',async t=>{
  const session = await setup(t,`
    public void Reserve() { for (int i=0;i<63;i++) new CancellationTokenSource(30000); }
    public void Pause(int n) => Thread.Sleep(n);
  `,{cooperativeSleep:true});
  const first = session.create('Entry'), second = session.create('Entry');
  first.invoke('Reserve');
  const pending = first.invoke('Pause',-1);
  assert.throws(()=>second.invoke('Pause',0),/timer limit/);
  first.dispose();
  await assert.rejects(pending,/disposed/i);
  second.invoke('Reserve');
  await second.invoke('Pause',0);
});
