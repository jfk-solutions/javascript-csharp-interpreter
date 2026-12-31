import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, genericMethod, hostEvent } from '../src/index.js';

test('host array Count properties coexist with LINQ calls without probing inherited members', async () => {
  const items = [1,2,3], inherited = [2,3], methods = [1,2];
  let reads = 0;
  Object.defineProperty(items, 'Count', {get() { reads++; return this.length; }});
  const prototype = Object.create(Array.prototype);
  Object.defineProperty(prototype, 'Count', {get() { assert.fail('Read an inherited host property'); }});
  Object.setPrototypeOf(inherited, prototype);
  Object.defineProperty(methods, 'Count', {value() { return this.length + 10; }});
  const instance = await new CSharpInterpreter({globals:{items,inherited,methods}}).createAsync(`
    using System.Linq;
    class Example {
      object Property() => items.Count;
      int[] Calls() => new[] { items.Count(), items.Count(x => x > 1),
        inherited.Count(), methods.Count(), Enumerable.Count(methods) };
    }`);
  assert.deepEqual(instance.invoke('Calls'), [3,2,2,12,2]);
  assert.equal(reads, 0);
  assert.equal(instance.invoke('Property'), 3);
  items.push(4);
  assert.equal(instance.invoke('Property'), 4);
  assert.equal(reads, 2);
});

test('generic host operations preserve their receiver and closed factory names', () => {
  const sensor = {
    Value:10,
    Read:genericMethod(function(types,delta) {
      assert.deepEqual(types,['Data.Tag','List<int>']);
      return this.Value + delta;
    })
  };
  const engine = new CSharpInterpreter({globals:{Sensor:sensor},classes:{
    Box:genericMethod((types,value)=>({Name:types.join('|'),Value:value}))
  }});
  const script = engine.create(`
    var box = new Box<Dictionary<int,string>,int[]>(Sensor.Read<Data.Tag,List<int>>(2));
    return $"{box.Name}={box.Value}";`);
  assert.equal(script.invoke('Main'),'Dictionary<int,string>|int[]=12');
});

test('host event listeners follow -= and disposal including repeated subscriptions', () => {
  const active = [];
  const Changed = hostEvent(fn=>{
    active.push(fn);
    return ()=>active.splice(active.lastIndexOf(fn),1);
  });
  const script = new CSharpInterpreter({globals:{Meter:{Changed}}}).create(`
    class Counter {
      int n;
      void Add(int x) { n += x; }
      void Start() { Meter.Changed += Add; }
      void Stop() { Meter.Changed -= Add; }
      int Total() => n;
    }`);
  script.invoke('Start');
  script.invoke('Start');
  assert.equal(active.length,2);
  script.invoke('Stop');
  assert.equal(active.length,1);
  const [handler]=active;
  handler(7);
  assert.equal(script.invoke('Total'),7);
  script.dispose();
  assert.equal(active.length,0);
  assert.throws(()=>handler(1),/disposed/);
});

test('custom add/remove accessors receive the delegate assigned to the event', () => {
  const script = new CSharpInterpreter().create(`
    class Counter {
      Action saved;
      int count;
      event Action Changed {
        add { saved += value; }
        remove { saved -= value; }
      }
      void Next() => count++;
      int Run() {
        Changed += Next;
        saved?.Invoke();
        Changed -= Next;
        saved?.Invoke();
        return count;
      }
    }`);
  assert.equal(script.invoke('Run'),1);
});

test('interpolation aligns using a constant expression', () => {
  const instance = new CSharpInterpreter().create('const int width = 3; return $"{5,width+1}";');
  assert.equal(instance.invoke('Main'),'   5');
});

test('implicit XNamespace conversion uses a registered runtime module',async ()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Xml.Linq;
    XNamespace ns = "urn:items";
    return new XElement(ns + "item","Test").ToString();`);
  assert.match(instance.invoke('Main'),/<item xmlns="urn:items">Test<\/item>/);
});
