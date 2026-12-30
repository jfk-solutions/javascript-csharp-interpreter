import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function setup(t,body,options) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
  const script = await new CSharpInterpreter(options).createAsync(
    'using System; using System.Timers; using System.Threading.Tasks; class C {' + body + '}');
  t.after(() => script.dispose());
  return (...args) => script.invoke(...args);
}

test('timer subscriptions retain identity, sender and SignalTime across ticks', async t => {
  const invoke = await setup(t,`
    Timer clock = new Timer(20);
    int count;
    DateTime last;
    void Add(object sender, ElapsedEventArgs e) {
      if (sender == clock) count++;
      last = e.SignalTime;
    }
    void Start() {
      clock.Elapsed += new ElapsedEventHandler(Add);
      clock.Elapsed += Add;
      clock.Elapsed -= Add;
      clock.Start();
      clock.Start();
    }
    void Off() { clock.Elapsed -= Add; }
    int Count() => count;
    DateTime Last() => last;
  `);
  invoke('Start');
  t.mock.timers.tick(20);
  assert.equal(invoke('Count'),1);
  assert.equal(invoke('Last').getTime(),20);
  t.mock.timers.tick(20);
  assert.equal(invoke('Count'),2);
  invoke('Off');
  t.mock.timers.tick(20);
  assert.equal(invoke('Count'),2);
});

test('one shot, interval update, Stop, re-enable and explicit Dispose', async t => {
  const invoke = await setup(t,`
    Timer clock = new Timer() { AutoReset = false, Interval = 30 };
    int count;
    void Start() { clock.Elapsed += (sender, e) => count++; clock.Enabled = true; }
    void SetPeriod() => clock.Interval = 8.5;
    bool Enabled() => clock.Enabled;
    void Enable() => clock.Enabled = true;
    void Stop() => clock.Stop();
    void Dispose() => clock.Dispose();
    int Count() => count;
  `);
  invoke('Start');
  t.mock.timers.tick(10);
  invoke('SetPeriod');
  t.mock.timers.tick(8);
  assert.equal(invoke('Count'),0);
  t.mock.timers.tick(1);
  assert.equal(invoke('Count'),1);
  assert.equal(invoke('Enabled'),false);
  invoke('Enable');
  invoke('Stop');
  t.mock.timers.tick(30);
  assert.equal(invoke('Count'),1);
  invoke('Enable');
  invoke('Dispose');
  t.mock.timers.tick(30);
  assert.equal(invoke('Count'),1);
  assert.throws(()=>invoke('Enable'),/disposed/);
});

test('instance disposal clears scheduled events and active timers are bounded', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let calls = 0;
  const script = await new CSharpInterpreter({globals:{Record:()=>calls++}}).createAsync(`
    class C {
      void Add(double interval) {
        var clock = new System.Timers.Timer(interval);
        clock.Elapsed += (s,e) => Record();
        clock.Start();
      }
    }`);
  assert.throws(()=>script.invoke('Add',0),/interval/);
  for (let i=0;i<16;i++) script.invoke('Add',10);
  assert.throws(()=>script.invoke('Add',10),/timer limit/);
  t.mock.timers.tick(10);
  assert.equal(calls,16);
  script.dispose();
  t.mock.timers.tick(10);
  assert.equal(calls,16);
});

test('timer budget exhaustion stops the timer and reports the failure', async t => {
  const errors = [];
  const invoke = await setup(t,`
    Timer clock = new Timer(10);
    void Start() { clock.Elapsed += (s,e) => { while (true) {} }; clock.Start(); }
    bool Enabled() => clock.Enabled;
  `,{maxSteps:100,onError:error=>errors.push(error)});
  invoke('Start');
  t.mock.timers.tick(10);
  assert.equal(invoke('Enabled'),false);
  assert.equal(errors.length,1);
  assert.match(errors[0].message,/Step limit/);
});

test('a failed constructor cancels already enabled timers', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let count = 0;
  const engine = new CSharpInterpreter({globals:{Record:()=>count++}});
  await assert.rejects(engine.createAsync(`
    using System;
    using System.Timers;
    class C {
      C() {
        var timer = new Timer(1);
        timer.Elapsed += (sender,e) => Record();
        timer.Start();
        throw new Exception("incomplete");
      }
    }`),/incomplete/);
  t.mock.timers.tick(2);
  assert.equal(count,0);
});

test('async handlers cannot pile up and rejection stops the timer', async t => {
  const errors = [];
  let release;
  const wait = new Promise(resolve=>{ release = resolve; });
  const invoke = await setup(t,`
    Timer clock = new Timer(10);
    int count;
    async void Fail(object sender, ElapsedEventArgs e) {
      count++;
      await Wait();
      throw new Exception("timer failure");
    }
    void Start() {
      clock.Elapsed += Fail;
      clock.Elapsed += (s,e) => count++;
      clock.Start();
    }
    bool Enabled() => clock.Enabled;
    int Count() => count;
  `,{globals:{Wait:()=>wait},onError:error=>errors.push(error)});
  invoke('Start');
  t.mock.timers.tick(10);
  t.mock.timers.tick(30);
  assert.equal(invoke('Count'),2);
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(invoke('Enabled'),false);
  assert.equal(errors[0].message,'timer failure');
});
