import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter,hostEvent} from '../src/index.js';

const source = `
  class Counter {
    int total;
    void Add(int n) { total += n; }
    public void Start() { Meter.Changed += Add; }
    public void Stop() { Meter.Changed -= Add; }
    public void Share() { Meter.Changed += Meter.Record; }
    public void Unshare() { Meter.Changed -= Meter.Record; }
    public int Total() => total;
  }
  class Broken {
    public Broken() {
      Meter.Changed += Meter.Record;
      throw new System.Exception("constructor failed");
    }
  }`;

function meter(cleanup) {
  const active = new Set(), removed = [], recorded = [];
  let next = 0;
  const Meter = {
    Record(value) { recorded.push(value); },
    Changed:hostEvent(handler=>{
      const id = ++next;
      active.add(handler);
      return ()=>{
        removed.push(id);
        active.delete(handler);
        cleanup?.(id);
      };
    })
  };
  return {Meter,active,removed,recorded,emit(value){ for (const fn of active) fn(value); }};
}

test('entry disposal removes only its subscriptions and leaves sibling handlers live',t=>{
  const bus = meter();
  const session = new CSharpInterpreter({globals:{Meter:bus.Meter}}).createSession(source);
  t.after(()=>session.dispose());
  const first = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  const second = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  const shared = session.create('Counter');
  first.invoke('Start');
  second.invoke('Start');
  first.invoke('Start');
  shared.invoke('Start');
  const [retained] = bus.active;
  bus.emit(3);
  assert.equal(first.invoke('Total'),6);
  first.invoke('Stop');
  first.dispose();
  first.dispose();
  assert.equal(first.signal.aborted,true);
  assert.equal(second.signal.aborted,false);
  assert.deepEqual(bus.removed,[3,1]);
  assert.throws(()=>retained(1),/disposed/i);
  bus.emit(2);
  assert.equal(second.invoke('Total'),5);
  assert.equal(shared.invoke('Total'),5);
  second.dispose();
  bus.emit(1);
  assert.equal(shared.invoke('Total'),6);
  session.dispose();
  assert.equal(shared.signal.aborted,true);
  assert.equal(bus.active.size,0);
  assert.deepEqual(bus.removed,[3,1,2,4]);
});

test('the same delegate on a shared host target cannot unsubscribe another entry',t=>{
  const bus = meter();
  const session = new CSharpInterpreter().createSession(source);
  t.after(()=>session.dispose());
  const first = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  const second = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  first.invoke('Share');
  second.invoke('Unshare');
  assert.equal(bus.active.size,1);
  second.invoke('Share');
  assert.equal(bus.active.size,2);
  bus.emit(4);
  first.invoke('Unshare');
  assert.deepEqual(bus.removed,[1]);
  first.dispose();
  bus.emit(5);
  assert.deepEqual(bus.recorded,[4,4,5]);
  session.dispose();
  assert.deepEqual(bus.removed,[1,2]);
});

test('a failed constructor releases listeners without disturbing a sibling',t=>{
  const bus = meter();
  const session = new CSharpInterpreter().createSession(source);
  t.after(()=>session.dispose());
  const sibling = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  sibling.invoke('Start');
  assert.throws(()=>session.createWithBindings({globals:{Meter:bus.Meter}},'Broken'),/constructor failed/);
  assert.deepEqual(bus.removed,[2]);
  bus.emit(2);
  assert.equal(sibling.invoke('Total'),2);
});

test('reentrant entry disposal inside subscribe releases the returned cleanup once',t=>{
  let entry,removed = 0;
  const Meter = {Changed:hostEvent(()=>{
    entry.dispose();
    return ()=>{ removed++; };
  })};
  const session = new CSharpInterpreter().createSession(source);
  t.after(()=>session.dispose());
  entry = session.createWithBindings({globals:{Meter}},'Counter');
  assert.throws(()=>entry.invoke('Start'),/disposed/i);
  session.dispose();
  assert.equal(removed,1);
});

test('entry cleanup continues through failures and reentrant sibling disposal',t=>{
  let second;
  const bus = meter(id=>{
    if (id===3) {
      second.dispose();
      throw new Error('unsubscribe failed');
    }
  });
  const session = new CSharpInterpreter().createSession(source);
  t.after(()=>session.dispose());
  const first = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  second = session.createWithBindings({globals:{Meter:bus.Meter}},'Counter');
  first.invoke('Start');
  second.invoke('Start');
  first.invoke('Start');
  assert.throws(()=>first.dispose(),AggregateError);
  session.dispose();
  assert.deepEqual(bus.removed,[3,2,1]);
  assert.equal(bus.active.size,0);
});
