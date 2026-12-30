import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('host factories, callbacks, properties and receiver identity', () => {
  const meter = { Value:1, Add(n) { this.Value += n; } };
  let fire;
  const engine = new CSharpInterpreter({
    globals:{Meter:meter},
    classes:{Trigger:fn=>({ Register() { fire=fn; } })},
  });
  const script = engine.create(`
    class Counter {
      private int delta = 2;
      void Tick() { Meter.Add(delta); }
      public int Start(int next) {
        var t = new Trigger(Tick);
        t.Register();
        Meter.Value += next;
        return Meter.Value;
      }
    }`);
  assert.equal(script.invoke('Start',5),6);
  fire();
  assert.equal(meter.Value,8);
  script.dispose();
  assert.throws(fire,/disposed/);
});

test('one class can have independent instances and nested calls', () => {
  const source = 'class C { int n = 0; int Next() { n += 1; return n; } int Sum() { return Next()+Next(); } }';
  const engine = new CSharpInterpreter();
  const a = engine.create(source), b = engine.create(source);
  assert.equal(a.invoke('Sum'),3);
  assert.equal(a.invoke('Next'),3);
  assert.equal(b.invoke('Next'),1);
});

test('no inherited properties, implicit globals or unregistered classes', () => {
  const engine = new CSharpInterpreter({globals:{item:{}}});
  for (const expression of ['item.constructor','item.__proto__','item.toString()', 'window','new File()','item.newKey = 2']) {
    assert.throws(()=>engine.create('class T { object Run(){return '+expression+';} }').invoke('Run'),/Unavailable/);
  }
});

test('execution budgets include loops and nested invocations', () => {
  const engine = new CSharpInterpreter({maxSteps:100,maxDepth:5});
  const script = engine.create('class T { void Loop(){while(true){} } void Recurse(){Recurse();} int Safe(){return 3;} }');
  assert.throws(()=>script.invoke('Loop'),/Step limit/);
  assert.throws(()=>script.invoke('Recurse'),/depth limit/);
  assert.equal(script.invoke('Safe'),3);
});
