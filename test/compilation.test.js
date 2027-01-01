import test from 'node:test';
import assert from 'node:assert/strict';
import {parse,CSharpInterpreter} from '../src/index.js';

const files = (...sources)=>sources.map((source,i)=>({path:i+'.cs',source}));

test('init writes stay on the initialized receiver and expire before callbacks',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Threading.Tasks;
    record Sample(int Id) {
      readonly int stored;
      public int Value { get => stored; init { stored = value; this.Other = value + 1; } }
      public int Other { get; init; }
      public Action Later { get; init; }
      public Sample() : this(3) { this.Other=4; Later=()=>{ Other=10; }; }
      public void Bad() { Other=12; }
    }
    record struct Pair(int X);
    readonly record struct Frozen(int X);
    class Probe {
      Sample item = new Sample();
      int Read() => item.Other;
      int Copy() { var x = item with { Value=6 }; return x.Value + x.Other; }
      async Task<int> Async() {
        var x = new Sample { Value = await Task.FromResult(8) };
        var y = x with { Value = await Task.FromResult(20) };
        return x.Other + y.Other;
      }
      int Mutable() { var pair=new Pair(1); pair.X=2; return pair.X; }
      void Change() { item.Value=20; }
      void Self() => item.Bad();
      void Late() => item.Later();
      void Positional() { item.Id=11; }
      void Immutable() { var f=new Frozen(1); f.X=2; }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Read'),4);
  assert.equal(app.invoke('Copy'),13);
  assert.equal(await app.invoke('Async'),30);
  assert.equal(app.invoke('Mutable'),2);
  for (const name of ['Change','Self','Late','Positional','Immutable'])
    assert.throws(()=>app.invoke(name),/Invalid assignment/,name);
  assert.equal(app.invoke('Read'),4);
});

test('required member checks precede initialization but never run for parse-only analysis',async()=>{
  let touched=0;
  const engine=new CSharpInterpreter({diagnostics:true,globals:{Host:{Started(){touched++;}}}});
  const types = `namespace Model {
    public class Base { public required string Name { get; init; } }
    public class Item : Base { public required int Id; }
  }`;
  for (const body of ['Item Build()=>new Item { Name="a" };','Item Build()=>new() { Id=2 };',
    'Item Build(){ Item value=new();return value; }','Item Value=new();',
    'Item Build(bool flag)=>flag?new(){Name="ok",Id=1}:new();']) {
    const project=files(types,`using Model;
      class App {
        static App(){Host.Started();}
        ${body}
      }`);
    assert.doesNotThrow(()=>engine.parse(project));
    const invalid = e=>e instanceof SyntaxError && e.code==='CS9035' && e.sourcePath==='1.cs';
    assert.throws(()=>engine.create(project,'App'),invalid);
    await assert.rejects(engine.createSessionAsync(project),invalid);
  }
  assert.equal(touched,0);
});

test('SetsRequiredMembers exempts the selected constructor only',()=>{
  const model=`using System.Diagnostics.CodeAnalysis;
    class Item {
      public required int Id { get; init; } = 1;
      [SetsRequiredMembers] public Item(int value) { Id=value; }
      public Item(string label) { }
    }`;
  const engine=new CSharpInterpreter();
  assert.throws(()=>engine.create(model+'class App { Item Make()=>new Item("x"); }','App'),/CS9035/);
  const app=engine.create(model+`class App {
      int Run(){Item a=new(5); Item b=new("x"){Id=6}; return a.Id+b.Id;}
    }`,'App');
  assert.equal(app.invoke('Run'),11);
  app.dispose();
});

test('named arguments and constructor chains honor SetsRequiredMembers',()=>{
  const engine=new CSharpInterpreter();
  assert.throws(()=>engine.createSession(`
    class Parent { [SetsRequiredMembers] public Parent() {} }
    class Child : Parent { }`),e=>e.code==='CS9039');
  const root=`using System.Diagnostics.CodeAnalysis;
    class Root {
      public required int Id;
      [SetsRequiredMembers] public Root(int value=1) { Id=value; }
      public Root(string label) { }
    }`;
  for (const child of ['class Child : Root {}','class Child : Root { public Child() : base(value:2) {} }',
    'class Child : Root { [SetsRequiredMembers] public Child() {} public Child(bool b):this(){} }'])
    assert.throws(()=>engine.createSession(root+child),e=>e.code==='CS9039',child);
  assert.throws(()=>engine.createSession(root+'class Use { Root item=new Root(label:"x"); }'),e=>e.code==='CS9035');
  const app=engine.create(root+`
    class Child : Root { [SetsRequiredMembers] public Child() : base(value:3) {} }
    class Use { public int Read()=>new Child().Id+new Root(value:5).Id; }`,'Use');
  assert.equal(app.invoke('Read'),8);
  app.dispose();
});

test('new() rejects types that still need an initializer and accepts a declared exemption',()=>{
  const engine=new CSharpInterpreter();
  const types=`
    using System.Diagnostics.CodeAnalysis;
    class Root { public required int Id; }
    class Unready : Root { }
    class Ready : Root { [SetsRequiredMembers] public Ready() { Id=4; } }
    struct Point { public required int X; }
    class Factory<T> where T:new() { public T Make()=>new T(); }
    class Wrap<T> {}
  `;
  for (const member of [
    'Factory<Unready> value;', 'Factory<Point> Create()=>null;',
    'void Take(Wrap<Factory<Root>> x) {}', 'void Run(){Factory<Root> factory=null;}',
    'void Run(){var f=new Factory<Point>();}'
  ]) assert.throws(()=>engine.createSession(types+'class Use {'+member+'}'),e=>e.code==='CS9040',member);
  const app=engine.create(types+`
    class Use {
      T Build<T>() where T:new() => new T();
      int Read()=>new Factory<Ready>().Make().Id;
      object Invalid()=>Build<Unready>();
    }`,'Use');
  assert.equal(app.invoke('Read'),4);
  assert.throws(()=>app.invoke('Invalid'),/constraint|overload|argument|method/i);
  app.dispose();
});

test('invalid required declarations report the problem during session creation',()=>{
  for (const [member,code] of [['public required static int X;','CS0106'],
    ['public required readonly int X;','CS9034'],['public required int X {get; private set;}','CS9032']])
    assert.throws(()=>new CSharpInterpreter().createSession('public class C {'+member+'}'),e=>e.code===code);
});

test('required overrides and hidden fields are validated even without a new expression',()=>{
  const engine=new CSharpInterpreter();
  const base='class Base { public required virtual string Title {get;init;} public required int Number; }';
  for (const [member,code] of [
    ['public override string Title {get;init;}','CS9030'],
    ['public new required int Number;','CS9031'],
    ['public new int Title() => 3;','CS9031']
  ]) {
    const sources=files(base+'class Middle: Base {}','class Child: Middle {'+member+'}');
    assert.doesNotThrow(()=>engine.parse(sources));
    assert.throws(()=>engine.createSession(sources),e=>e.code===code && e.sourcePath==='1.cs');
  }
  const app=engine.create(base+`
    class Child: Base { public required override string Title {get;init;} }
    class App { string Run()=>new Child { Number=2, Title="yes" }.Title; }`,'App');
  assert.equal(app.invoke('Run'),'yes');
  app.dispose();
});

test('required visibility considers the containing type and explicit setter modifiers',()=>{
  const engine=new CSharpInterpreter();
  for (const type of [
    'class C { required int X; }',
    'class C { private required int X; }',
    'class C { public required int X { get; private protected init; } }',
    'public class C { protected class D { internal required int X; } }',
    'public class C { public class D { internal required int X; } }'
  ]) assert.throws(()=>engine.createSession(type),e=>e.code==='CS9032',type);
  const session=engine.createSession(`
    class Outer {
      internal required int X;
      public required int Y {get;protected internal init;}
      public class Child { internal required int Z; }
    }`);
  session.dispose();
});

test('nested collection mutations cannot satisfy a required assignment',async()=>{
  const source=`
    using System.Collections.Generic;
    class Data { public required List<int> Items {get;init;} = new(); }
    class Probe { int Run()=>new Data { Items = {1,2} }.Items.Count; }`;
  const engine=new CSharpInterpreter();
  await assert.rejects(engine.createAsync(source,'Probe'),e=>e.code==='CS9036');
  const app=await engine.createAsync(source.replace('= {1,2}', '= [1,2]'),'Probe');
  assert.equal(app.invoke('Run'),2);
  app.dispose();
});

test('ref return diagnostics distinguish local storage from caller-owned references',()=>{
  const engine=new CSharpInterpreter();
  for (const [method,code] of [
    ['ref int Bad(){int x=1;return ref x;}','CS8168'],
    ['ref int Bad(int x)=>ref x;','CS8166'],
    ['ref int Bad(scoped ref int x)=>ref x;','CS9075'],
    ['ref int Bad(out int x){x=1;return ref x;}','CS9075'],
    ['ref int Bad(ref int x){scoped ref int alias=ref x;return ref alias;}','CS8157'],
    ['ref int Bad(){int x=1;ref int alias=ref x;return ref alias;}','CS8157'],
    ['ref int Bad(bool b,ref int z){int x=1;return ref (b?ref x:ref z);}','CS8168']
  ]) assert.throws(()=>engine.create('class C {'+method+'}'),e=>e.code===code);
  const app=engine.create(`class C {
    ref int Keep(ref int n) { ref int alias=ref n; return ref alias; }
    ref readonly int Read(in int n) { ref readonly int alias=ref n; return ref alias; }
    int Run(){int value=2;Keep(ref value)=11;return value;}
  }`);
  assert.equal(app.invoke('Run'),11);
  app.dispose();
});

test('namespace imports shadow outer aliases, imported types and static imports by scope',()=>{
  const declarations = `
    namespace A { class Item { public int Read()=>1; } }
    namespace B { class Item { public int Read()=>2; } }
    namespace N.B { class Item { public int Read()=>4; } }
    static class Tools { public class Item { public int Read()=>8; } }`;
  const app = 'class App { public int Run()=>new Item().Read(); }';
  for (const [source,expected] of [
    ['using A; namespace N { using B; '+app+' }',4],
    ['using Item=A.Item; namespace N { using global::B; '+app+' }',2],
    ['using Item=B.Item; namespace N { '+app+' }',2],
    ['global using A; namespace N; using static Tools; '+app,8],
    ['using static Tools; namespace N; using A; '+app,1],
    ['using A; namespace N; using Item=B.Item; '+app,4]
  ]) {
    const script = new CSharpInterpreter().create(files(declarations,source),'N.App');
    try { assert.equal(script.invoke('Run'),expected,source); }
    finally { script.dispose(); }
  }
  const script = new CSharpInterpreter().create(files(declarations,'using A; using B; namespace N; '+app),'N.App');
  try { assert.throws(()=>script.invoke('Run'),/Ambiguous type: Item/); }
  finally { script.dispose(); }
});

test('parse separately, merge partial implementations with source locations and no side effects',()=>{
  let calls = 0;
  const engine = new CSharpInterpreter({globals:{Hook:{Read(){calls++;return 2;}}}});
  const input = files(
    'namespace Demo; [A] partial class Box { int x = Hook.Read(); public partial int Get(); }',
    'namespace Demo; [B] partial class Box { [Tag] public partial int Get()=>x; }');
  const unit = engine.parse(input);
  assert.equal(calls,0);
  assert.equal(unit.classes.length,1);
  const [box] = unit.classes;
  assert.deepEqual(box.attributes.map(a=>a.name),['A','B']);
  assert.equal(box.fields[0].sourcePath,'0.cs');
  assert.equal(box.methods.length,1);
  assert.equal(box.methods[0].sourcePath,'1.cs');
  assert.ok(box.methods[0].modifiers.includes('partial'));
  assert.equal(box.methods[0].attributes[0].name,'Tag');
  const app = engine.create(input,'Demo.Box');
  assert.equal(app.invoke('Get'),2);
  assert.equal(calls,1);
  app.dispose();
});

test('global imports participate in every file, aliases remain lexical in partial methods and fields',async ()=>{
  const input = files(
    'using Item = A.Entry; namespace Demo; partial class App { int a = new Item().N; int First()=>Item.Value; }',
    'using Item = B.Entry; namespace Demo; partial class App { int b = new Item().N; int Second => Item.Value; public int Run()=>new[]{a,b,First(),Second}.Sum(); }',
    'namespace A; class Entry { public int N=1; public static int Value=>10; }',
    'namespace B; class Entry { public int N=2; public static int Value=>20; }',
    'global using System.Linq;');
  const app = await new CSharpInterpreter().createAsync(input,'Demo.App');
  assert.equal(app.invoke('Run'),33);
  app.dispose();
});

test('namespace re-openings keep their own aliases on fields and partial implementations in one file',()=>{
  const source = `
    namespace Red { class Entry { public int N=1; public static int Value=>10; } }
    namespace Blue { class Entry { public int N=2; public static int Value=>20; } }
    namespace Demo {
      using Pick = global::Red.Entry;
      namespace Forms {
        partial class App {
          int left = new Pick().N;
          int First() => Pick.Value;
          public partial int Last();
        }
      }
    }
    namespace Demo.Forms {
      using Pick = global::Blue.Entry;
      partial class App {
        int right = new Pick().N;
        public partial int Last() => Pick.Value;
        int Run() => left + right + First() + Last();
      }
    }
  `;
  const engine = new CSharpInterpreter();
  for (const input of [source,files(source)]) {
    const app = engine.create(input,'Demo.Forms.App');
    assert.equal(app.invoke('Run'),33);
    app.dispose();
  }
  assert.deepEqual(engine.analyzeProject(files(source)).dependencies('Demo.Forms.App'),{
    types:['Blue.Entry','Demo.Forms.App','Red.Entry'],files:['0.cs']
  });
});

test('global qualification, lexical scope and source paths survive project import merging',()=>{
  const unit = parse(files('global using Text = global::System.String;',`
    using static global::System.Math;
    namespace App {
      using Root = global::System;
      namespace Inner {
        using static global::System.Console;
        partial class C { int Count() => Abs(-1); }
      }
    }
    namespace App.Inner {
      using Base = global::System.Exception;
      partial class C : Base { string Read() => Message; }
    }
  `));
  const [type] = unit.classes;
  assert.deepEqual(type.usings.map(u=>[u.name,u.namespace,u.sourcePath]),[
    ['System.String','','0.cs'],['System.Math','','1.cs'],
    ['System','App','1.cs'],['System.Console','App.Inner','1.cs']
  ]);
  assert.ok(unit.usings.every(u=>u.globalQualified));
  assert.deepEqual(unit.usings.filter(u=>u.global).map(u=>u.alias),['Text']);
  assert.deepEqual(type.usings.filter(u=>u.static).map(u=>u.name),['System.Math','System.Console']);
  assert.equal(type.baseLexical.sourcePath,'1.cs');
  assert.deepEqual(type.baseLexical.usings.map(u=>u.name),['System.String','System.Math','System.Exception']);
  assert.equal(type.methods[1].lexical.usings,type.baseLexical.usings);
});

test('file-local preprocessing and global symbols work with generic base types in another file',()=>{
  const input = files(
    '#define ONLY_HERE\n#if ONLY_HERE && ALL\nnamespace Lib; class Base<T> { public T Id(T n)=>n; }\n#endif',
    '#if ONLY_HERE\n#error bad\n#endif\nusing Lib; class App:Base<int> { int Run()=>Id(17); }');
  const app = new CSharpInterpreter({symbols:['ALL']}).create(input,'App');
  assert.equal(app.invoke('Run'),17);
  app.dispose();
});

test('diagnostics identify the offending file and reject ambiguous input before execution',()=>{
  assert.throws(()=>parse(files('class A {}','class B {')),error=>error instanceof SyntaxError && error.path==='1.cs');
  assert.throws(()=>parse(files('class A {}','class A {}')),/Conflicting type A/);
  assert.throws(()=>parse(files('int x=1;','int y=2;')),/Top-level/);
  assert.throws(()=>parse([...files(''),...files('')]),/Duplicate source path/);
  for (const bad of [[],[{}],[null],['text']]) assert.throws(()=>parse(bad),TypeError);
});

test('one top-level entry can use dependencies and qualified libraries from another file',async ()=>{
  const output = [];
  const app = await new CSharpInterpreter({write:text=>output.push(text)}).createAsync(files(
    'System.Console.WriteLine(Helpers.Message());',
    'static class Helpers { public static string Message()=>System.Linq.Enumerable.Range(1,3).Sum().ToString(); }'
  ),'Program');
  app.invoke('Main');
  assert.equal(output.join('').trim(),'6');
  app.dispose();
});
test('Conditional uses caller file symbols and never filters direct host invocation',t=>{
  const files = [
    {path:'Logging.cs',source:`using System.Diagnostics;
      partial class App {
        int state;
        [Conditional("LOCAL_LOG")] public void Log(int value) => state += value;
        public int Current() => state;
      }`},
    {path:'Enabled.cs',source:`#define LOCAL_LOG
      partial class App { public void Enabled() => Log(++state); }`},
    {path:'Disabled.cs',source:`#undef LOCAL_LOG
      partial class App { public void Disabled() => Log(++state); }`}
  ];
  for (const symbols of [[],['LOCAL_LOG']]) {
    const app = new CSharpInterpreter({symbols}).create(files,'App');
    t.after(()=>app.dispose());
    app.invoke('Disabled');
    assert.equal(app.invoke('Current'),0);
    app.invoke('Enabled');
    assert.equal(app.invoke('Current'),2);
    app.invokeWhere('Log',m=>m.parameters[0].type==='int',3);
    assert.equal(app.invoke('Current'),5);
  }
});
