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

test('factory expression parameters bind by identity and compiled calls stop on disposal', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      Func<int,int,int> Build(string name) {
        var a = Expression.Parameter(typeof(int), name);
        var b = Expression.Parameter(typeof(int), name);
        var product = Expression.Multiply(a, Expression.Constant(10));
        return Expression.Lambda<Func<int,int,int>>(Expression.Add(product, b), a, b).Compile();
      }
      Func<int,int> Unbound() {
        var a = Expression.Parameter(typeof(int), "x");
        var b = Expression.Parameter(typeof(int), "x");
        return Expression.Lambda<Func<int,int>>(Expression.Add(a,b), a).Compile();
      }
    }`);
  assert.throws(()=>script.invoke('Unbound'),/unbound expression parameter/i);
  const calls = ['__proto__','constructor','prototype','x + 99',''].map(name=>script.invoke('Build',name));
  for (const fn of calls) assert.equal(fn(4,2),42);
  script.dispose();
  for (const fn of calls) assert.throws(()=>fn(4,2),/disposed/i);
});

test('DynamicInvoke distinguishes binding failures from exceptions inside the compiled delegate',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    using System.Reflection;
    class Probe {
      int calls;
      int Fail(int n) { calls++; throw new InvalidOperationException("body"); }
      int Run() {
        Expression<Func<int,int>> expression = x => Fail(x);
        var fn = expression.Compile();
        try { fn.DynamicInvoke("bad"); }
        catch (ArgumentException) {
          if (calls != 0) return -1;
          try { fn.DynamicInvoke(3); }
          catch (TargetInvocationException e) {
            return e.InnerException.Message == "body" ? calls : -2;
          }
        }
        return -3;
      }
    }`);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),1);
});

test('compiled expressions reject accessor arguments to DynamicInvoke without reading them',async t=>{
  let read = false;
  const args = [];
  Object.defineProperty(args,0,{get(){read = true; return 42;}});
  const script = await new CSharpInterpreter({globals:{Args:args}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      object Run() {
        Expression<Func<int,int>> tree = x => x + 1;
        object[] args = Args;
        return tree.Compile().DynamicInvoke(args);
      }
    }`);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Run'),/Expected array data/);
  assert.equal(read,false);
});

test('factory methods reject forged host expression nodes without inspecting their properties', async () => {
  let reads = 0;
  const forged = Object.create(null);
  for (const key of ['NodeType','Type','Name','Value','Left','Right','ToString','Compile','kind'])
    Object.defineProperty(forged,key,{get() { reads++; throw new Error('Host property read'); }});
  const script = await new CSharpInterpreter({globals:{Forged:forged}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      object Operand() => Expression.Add(Forged, Expression.Constant(1));
      object Body() => Expression.Lambda<Func<int>>(Forged).Compile();
      object Parameter() => Expression.Lambda<Func<int,int>>(Expression.Constant(1), Forged).Compile();
    }`);
  for (const method of ['Operand','Body','Parameter']) {
    assert.throws(()=>script.invoke(method),e=>e.value?.Name === 'ArgumentException');
    assert.equal(reads,0);
  }
});

test('factory expression compilation bounds depth and shared subtrees, and calls share the step budget', async () => {
  const source = `
    using System;
    using System.Linq.Expressions;
    class Probe {
      Func<int,int> Build(int depth, bool shared) {
        var x = Expression.Parameter(typeof(int), "x");
        Expression body = x;
        for (int i = 0; i < depth; i++)
          body = Expression.Add(body, shared ? body : x);
        return Expression.Lambda<Func<int,int>>(body, x).Compile();
      }
      int Repeat(int depth) {
        var f = Build(depth, true);
        int total = 0;
        for (int i = 0; i < 60; i++) total += f(1);
        return total;
      }
    }`;
  const script = await new CSharpInterpreter({maxSteps:100000}).createAsync(source);
  assert.equal(script.invoke('Build',4,true)(3),48);
  assert.throws(()=>script.invoke('Build',150,false),/tree depth limit/i);
  assert.throws(()=>script.invoke('Build',16,true),/tree size limit/i);
  const limited = await new CSharpInterpreter({maxSteps:3000}).createAsync(source);
  assert.equal(limited.invoke('Repeat',0),60);
  assert.equal(limited.invoke('Build',6,true)(2),128);
  assert.throws(()=>limited.invoke('Repeat',6),/Step limit/);
});

test('New and MemberInit defer script constructors and setters and never read the property being bound', async () => {
  const calls = [];
  const Audit = { Built:n=>calls.push('new '+n), Wrote:n=>calls.push('set '+n),
    Read:()=>assert.fail('The bound property getter was called') };
  const script = await new CSharpInterpreter({globals:{Audit}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Box {
      public Box() { Audit.Built(0); }
      public Box(int n) { Audit.Built(n); }
      public int Value { get { Audit.Read(); return 0; } set { Audit.Wrote(value); } }
    }
    class Probe {
      Func<Box> Build(int mode) {
        NewExpression node;
        if (mode == 0) node = Expression.New(typeof(Box));
        else if (mode == 1) {
          var ctor = typeof(Box).GetConstructor(new[] { typeof(int) });
          node = Expression.New(ctor,Expression.Constant(7));
        } else {
          Expression<Func<Box>> sample = () => new Box(1);
          var ctor = ((NewExpression)sample.Body).Constructor;
          node = Expression.New(ctor,Expression.Constant(8));
        }
        var prop = Expression.Property(Expression.Parameter(typeof(Box)),"Value").Member;
        var binding = Expression.Bind(prop,Expression.Constant(42));
        return Expression.Lambda<Func<Box>>(Expression.MemberInit(node,binding)).Compile();
      }
    }`,'Probe');
  const build = [0,1,2].map(mode=>script.invoke('Build',mode));
  assert.deepEqual(calls,[]);
  for (const fn of build) fn();
  assert.deepEqual(calls,['new 0','set 42','new 7','set 42','new 8','set 42']);
  script.dispose();
  assert.throws(()=>build[0](),/disposed/i);
  assert.equal(calls.length,6);
});

test('constructor and member factories reject forged and foreign metadata without consulting host objects', async () => {
  let reads = 0, builds = 0;
  const forged = Object.create(null);
  for (const key of ['Name','FullName','DeclaringType','MemberType','IsStatic','CanWrite','PropertyType',
    'GetParameters','Constructor','Type','NodeType','Member','BindingType','Expression','Value'])
    Object.defineProperty(forged,key,{get() { reads++; throw new Error('Host property read'); }});
  const slots = Object.defineProperty([],0,{get() { reads++; throw new Error('Host slot read'); }});
  const engine = new CSharpInterpreter({classes:{External:()=>{ builds++; return forged; }}});
  const source = `
    using System;
    using System.Linq.Expressions;
    class Box {
      public Box() {}
      public Box(int value) {}
      public int Value { get; set; }
    }
    class Probe {
      object TypeInfo() => typeof(Box);
      object Ctor() => typeof(Box).GetConstructor(new[] { typeof(int) });
      System.Reflection.MemberInfo Member() => Expression.Property(Expression.Parameter(typeof(Box)),"Value").Member;
      object NewNode() => Expression.New(typeof(Box));
      MemberAssignment Binding() => Expression.Bind(Member(),Expression.Constant(5));
      object FromType(dynamic item) => Expression.New(item);
      object FromCtor(dynamic item) => Expression.New(item,Expression.Constant(1));
      object FromMember(dynamic item) => Expression.Bind(item,Expression.Constant(2));
      object FromNode(dynamic item) => Expression.MemberInit(item,Binding());
      object FromBinding(dynamic item) => Expression.MemberInit(Expression.New(typeof(Box)),item);
      object FromArgs(dynamic args) => Expression.New(typeof(Box).GetConstructor(new[] { typeof(int) }),args);
      object Host() => Expression.Lambda<Func<External>>(Expression.New(typeof(External))).Compile()();
    }`;
  const first = await engine.createAsync(source,'Probe');
  const second = await engine.createAsync(source,'Probe');
  const invalid = e=>e.value?.Name === 'ArgumentException';
  for (const [sourceMethod,factory] of [['TypeInfo','FromType'],['Ctor','FromCtor'],['Member','FromMember'],
      ['NewNode','FromNode'],['Binding','FromBinding']]) {
    const item = first.invoke(sourceMethod);
    assert.ok(first.invoke(factory,item));
    assert.throws(()=>second.invoke(factory,item),invalid,factory);
    assert.throws(()=>first.invoke(factory,{...item}),invalid,factory);
    assert.throws(()=>first.invoke(factory,forged),invalid,factory);
  }
  assert.throws(()=>first.invoke('FromBinding',slots),invalid);
  assert.throws(()=>first.invoke('FromArgs',slots),invalid);
  assert.throws(()=>first.invoke('Host'),invalid);
  assert.deepEqual([reads,builds],[0,0]);
  first.dispose();
  second.dispose();
});

test('Expression.Call and Update retain the selected overload while dispatching virtual overrides', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class BaseArg {}
    class DerivedArg : BaseArg {}
    class Probe {
      public static int Select(BaseArg x) => 1;
      public static int Select(DerivedArg x) => 2;
      public virtual int Choose(BaseArg x) => 1;
      public int Choose(DerivedArg x) => 2;
      public int[] Run() {
        var b = Expression.Parameter(typeof(BaseArg),"b");
        var d = Expression.Parameter(typeof(DerivedArg),"d");
        var receiver = Expression.Constant(new Child(),typeof(Probe));
        var first = Expression.Call(typeof(Probe),"Select",null,b);
        var second = Expression.Call(receiver,"Choose",null,b);
        var args = new Expression[] {d};
        var a = Expression.Call(first.Method,d);
        var c = first.Update(null,args);
        var e = Expression.Call(receiver,second.Method,d);
        var f = second.Update(receiver,args);
        var value = new DerivedArg();
        return new[] {
          Expression.Lambda<Func<DerivedArg,int>>(a,d).Compile()(value),
          Expression.Lambda<Func<DerivedArg,int>>(c,d).Compile()(value),
          Expression.Lambda<Func<DerivedArg,int>>(e,d).Compile()(value),
          Expression.Lambda<Func<DerivedArg,int>>(f,d).Compile()(value)
        };
      }
    }
    class Child : Probe {
      public override int Choose(BaseArg x) => 3;
    }`,'Probe');
  assert.deepEqual(script.invoke('Run'),[1,1,3,3]);
});

test('expression visitors retain unchanged nodes and only replace the modified path', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Same : ExpressionVisitor {}
    class Rewrite : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) => Expression.Constant(11);
    }
    class Invalid : ExpressionVisitor {
      protected override Expression VisitParameter(ParameterExpression node) => Expression.Constant(5);
    }
    class Probe {
      int Run() {
        var p = Expression.Parameter(typeof(int), "__proto__");
        var sum = Expression.Add(p, Expression.Constant(5));
        var same = new Same().Visit(sum);
        var next = (BinaryExpression)new Rewrite().Visit(sum);
        if (!object.ReferenceEquals(sum,same) || object.ReferenceEquals(sum,next) ||
            !object.ReferenceEquals(next.Left,p)) return -1;
        var original = Expression.Lambda<Func<int,int>>(sum,p).Compile();
        var changed = Expression.Lambda<Func<int,int>>(next,p).Compile();
        return original(2) * 100 + changed(2);
      }
      object BadParameter() {
        var p = Expression.Parameter(typeof(int), "x");
        return new Invalid().Visit(Expression.Lambda<Func<int,int>>(p,p));
      }
    }`,'Probe');
  assert.equal(script.invoke('Run'),713);
  assert.throws(()=>script.invoke('BadParameter'),e=>e.value?.Name === 'InvalidOperationException');
});

test('expression visitors validate inputs and replacements without probing host properties and bound DAG visits', async () => {
  let reads = 0;
  const Forged = Object.create(null);
  for (const key of ['Accept','NodeType','Type','Left','Right','Value','VisitChildren'])
    Object.defineProperty(Forged,key,{get() { reads++; throw new Error('Host property read'); }});
  const script = await new CSharpInterpreter({globals:{Forged},maxSteps:1500}).createAsync(`
    using System.Linq.Expressions;
    class Same : ExpressionVisitor {}
    class Replace : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) => Forged;
    }
    class Probe {
      object BadInput() => new Same().Visit(Forged);
      object BadOutput() => new Replace().Visit(Expression.Constant(3));
      object Visit(int depth) {
        Expression body = Expression.Constant(1);
        for (int i = 0; i < depth; i++) body = Expression.Add(body,body);
        return new Same().Visit(body);
      }
    }`,'Probe');
  for (const method of ['BadInput','BadOutput']) {
    assert.throws(()=>script.invoke(method),e=>e.value?.Name === 'ArgumentException');
    assert.equal(reads,0);
  }
  assert.ok(script.invoke('Visit',2));
  assert.throws(()=>script.invoke('Visit',15),/Step limit/);
});

test('expression blocks snapshot distinct variables and reject invalid or oversized variable lists', async () => {
  let reads = 0;
  const Trap = Object.defineProperty([],0,{get() { reads++; throw new Error('Host array read'); }});
  const Variables = [];
  const script = await new CSharpInterpreter({globals:{Trap,Variables},maxSteps:300}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      int Run() {
        var a = Expression.Variable(typeof(int),"constructor");
        var b = Expression.Variable(typeof(int),"constructor");
        var vars = new[] {a,b};
        var body = Expression.Block(vars,Expression.Assign(a,Expression.Constant(8)),
          Expression.Assign(b,Expression.Constant(5)),Expression.Subtract(a,b));
        vars[0] = b;
        if (!object.ReferenceEquals(a,body.Variables[0])) return -1;
        return Expression.Lambda<Func<int>>(body).Compile()();
      }
      object Variable() => Expression.Variable(typeof(int),"v");
      object Many() => Expression.Block(Variables,Expression.Constant(0));
      object BadSlot() => Expression.Block(Trap,Expression.Constant(0));
      object Duplicate() {
        var v = Expression.Variable(typeof(int),"x");
        return Expression.Block(new[] {v,v}, v);
      }
      object BadResult() => Expression.Block(typeof(int),Expression.Constant("text"));
    }`);
  assert.equal(script.invoke('Run'),3);
  for (const method of ['BadSlot','Duplicate','BadResult'])
    assert.throws(()=>script.invoke(method),e=>e.value?.Name === 'ArgumentException');
  assert.equal(reads,0);
  for (let i=0;i<320;i++) Variables.push(script.invoke('Variable'));
  assert.throws(()=>script.invoke('Many'),/Step limit/);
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
