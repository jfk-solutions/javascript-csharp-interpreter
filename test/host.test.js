import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, genericMethod, hostEvent } from '../src/index.js';

test('building, inspecting, rendering and compiling expression trees do not evaluate host access', async () => {
  let reads = 0, calls = 0, offset = 4;
  const Sensor = {
    get Offset() { reads++; return offset; },
    Read(value) { calls++; return value * 2; }
  };
  const script = await new CSharpInterpreter({globals:{Sensor}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      Expression<Func<int,int>> tree = x => Sensor.Read(x) + Sensor.Offset;
      Expression<Func<int,int>> Tree() => tree;
      string Render() => tree.ToString();
      Func<int,int> Build() => tree.Compile();
      int Run(int x) => tree.Compile()(x);
    }`);
  const tree = script.invoke('Tree');
  for (const node of [tree,tree.Body,tree.Parameters[0]]) {
    assert.ok(Object.isFrozen(node));
    for (const key of ['ast','node','kind','params','body','locals','receiver','scope','owner'])
      assert.equal(Object.hasOwn(node,key),false,key);
  }
  assert.match(script.invoke('Render'),/x\s*=>/);
  const fn = script.invoke('Build');
  assert.deepEqual([reads,calls],[0,0]);
  assert.equal(fn(3),10);
  offset = 8;
  assert.equal(script.invoke('Run',5),18);
  assert.deepEqual([reads,calls],[2,2]);
  script.dispose();
  assert.throws(()=>fn(2),/disposed/i);
  assert.deepEqual([reads,calls],[2,2]);
});

test('compiled expression delegates enforce the step limit on calls from a host', async () => {
  const script = await new CSharpInterpreter({maxSteps:200}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      int Sum(int count) {
        int total = 0;
        for (int i = 0; i < count; i++) total += i;
        return total;
      }
      Func<int,int> Build() {
        Expression<Func<int,int>> tree = n => Sum(n);
        return tree.Compile();
      }
    }`);
  const fn = script.invoke('Build');
  assert.equal(fn(3),3);
  assert.throws(()=>fn(1000),/Step limit/);
  assert.equal(fn(4),6);
  script.dispose();
  assert.throws(()=>fn(0),/disposed/i);
});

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

test('interpolation formats only explicitly registered host scalars with their declared widths',t=>{
  const flag = {}, total = {}, label = {}, ratio = {};
  const calls = [];
  const scalar = value=>(type,mode)=>{ calls.push([type,mode]); return value; };
  const instance = new CSharpInterpreter({
    globals:{flag,total,label,ratio},
    hostScalarTypes:new WeakMap([[flag,'System.Boolean'],[total,'long'],[label,'string'],[ratio,'double']]),
    hostConversions:new WeakMap([[flag,scalar(false)],[total,scalar(-1n)],[label,scalar('rpm')],[ratio,scalar(2.5)]])
  }).create('return $"{flag,6}|{total:X}|{label,-4}|{ratio:F2}";');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Main'),' False|FFFFFFFFFFFFFFFF|rpm |2.50');
  assert.deepEqual(calls,['bool','long','string','double'].map(type=>[type,'implicit']));
});

test('interpolation captures each live scalar before a later await changes its value',async t=>{
  const flag = {};
  let state = false, reads = 0;
  const instance = await new CSharpInterpreter({
    globals:{flag,Toggle:async()=>{ state = true; return flag; }},
    hostScalarTypes:new WeakMap([[flag,'bool']]),
    hostConversions:new WeakMap([[flag,type=>{ reads++; return type==='bool' ? state : undefined; }]])
  }).createAsync(`
    using System.Threading.Tasks;
    class App { public async Task<string> Run() => $"{flag}|{await Toggle()}|{flag}"; }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),'False|True|True');
  assert.equal(reads,3);
});

test('custom interpolation handlers receive the wrapper without scalar conversion',async t=>{
  const flag = {};
  const instance = await new CSharpInterpreter({
    globals:{flag,Read:async()=>flag},
    hostScalarTypes:new WeakMap([[flag,'bool']]),
    hostConversions:new WeakMap([[flag,()=>assert.fail('Unexpected scalar conversion')]])
  }).createAsync(`
    using System.Runtime.CompilerServices;
    using System.Threading.Tasks;
    [InterpolatedStringHandler]
    struct Sink {
      public object Item;
      public Sink(int length, int count) { Item = null; }
      public void AppendFormatted(object item) { Item = item; }
    }
    class App {
      public object Sync() { Sink handler = $"{flag}"; return handler.Item; }
      public async Task<object> Async() { Sink handler = $"{await Read()}"; return handler.Item; }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Sync'),flag);
  assert.equal(await instance.invoke('Async'),flag);
});

test('interpolation never probes wrapper properties or guesses an unregistered conversion',t=>{
  const fail = ()=>assert.fail('Unexpected ambient conversion');
  const plain = {get Value(){return fail();},toString:fail,valueOf:fail,[Symbol.toPrimitive]:fail};
  const unspecified = {}, malformed = {};
  const instance = new CSharpInterpreter({
    globals:{plain,unspecified,malformed},
    hostScalarTypes:new WeakMap([[plain,'bool'],[malformed,'bool']]),
    hostConversions:new WeakMap([[unspecified,fail],[malformed,()=>plain]])
  }).create(`class App {
    string Plain() => $"{plain}";
    string Unspecified() => $"{unspecified}";
    string Malformed() => $"{malformed}";
  }`);
  t.after(()=>instance.dispose());
  assert.throws(()=>instance.invoke('Plain'),/Expected a scalar value/);
  assert.throws(()=>instance.invoke('Unspecified'),/Expected a scalar value/);
  assert.throws(()=>instance.invoke('Malformed'),/Expected a bool host operand/);
});

test('implicit XNamespace conversion uses a registered runtime module',async ()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Xml.Linq;
    XNamespace ns = "urn:items";
    return new XElement(ns + "item","Test").ToString();`);
  assert.match(instance.invoke('Main'),/<item xmlns="urn:items">Test<\/item>/);
});
