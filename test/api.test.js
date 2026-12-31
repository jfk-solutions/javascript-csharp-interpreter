import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, parse, createDecimal, isDecimal, decimalText, createRectangularArray } from '@jfk-solutions/javascript-csharp-interpreter';
import { parse as standalone } from '@jfk-solutions/javascript-csharp-interpreter/parser';

test('decimal values retain precision and scale across the public API', () => {
  const price = createDecimal('9007199254740993.0100');
  const script = new CSharpInterpreter({globals:{price}}).create(
    'class Invoice { public decimal Total(decimal fee) => price + fee; }','Invoice');
  const total = script.invoke('Total',createDecimal('0.2'));
  assert.ok(isDecimal(total) && Object.isFrozen(total));
  assert.equal(decimalText(total),'9007199254740993.2100');
  assert.equal(String(price),'9007199254740993.0100');
  assert.equal(decimalText(createRectangularArray('decimal',[1,1])[0][0]),'0');
  assert.equal(isDecimal({toString:price.toString}),false);
  assert.throws(()=>createDecimal({valueOf:()=>7}),TypeError);
  assert.throws(()=>createDecimal('1e100'));
  script.dispose();
});

test('the ESM package entry initializes the core runtime in a fresh process', async () => {
  const {execFileSync} = await import('node:child_process');
  execFileSync(process.execPath,['--input-type=module','-e',`
    import { CSharpInterpreter } from '@jfk-solutions/javascript-csharp-interpreter';
    const engine = new CSharpInterpreter();
    engine.create('class Logic {}','Logic').dispose();
    const script = await engine.createAsync('class Logic { string Run()=>System.Convert.ToString(123); }','Logic');
    if (script.invoke('Run') !== '123') throw new Error('Core conversion not initialized');
    script.dispose();
  `],{cwd:new URL('../',import.meta.url)});
});

test('public parsing never touches the host or invokes initializers', () => {
  const source = `
    using System.Text.Json;
    namespace Example;
    class Script {
      int n = Host.Read();
      Script() { Host.Write(n); }
      public int Run(int x) => x + n;
    }`;
  const engine = new CSharpInterpreter({
    globals: {get Host() { assert.fail('Unexpected host access'); }}
  });
  assert.equal(parse,standalone);
  for (const unit of [engine.parse(source),standalone(source)]) {
    assert.equal(unit.classes[0].namespace,'Example');
    assert.equal(unit.classes[0].fields[0].init.kind,'call');
    assert.deepEqual(unit.classes[0].methods.map(m=>m.name),['Script','Run']);
    assert.equal(unit.usings[0].name,'System.Text.Json');
  }
  assert.throws(()=>parse('class Bad {'),SyntaxError);
});

test('preprocessor configuration is shared by parse and execution', async () => {
  const code = `
    #if LOCAL
    class A { int Run() => 3; }
    #else
    class B {}
    #endif`;
  const engine = new CSharpInterpreter({symbols:['LOCAL']});
  assert.equal(parse(code).classes[0].name,'B');
  assert.equal(engine.parse(code).classes[0].name,'A');
  assert.equal(engine.create(code).invoke('Run'),3);
  assert.equal((await engine.createAsync(code)).invoke('Run'),3);
});

test('same short type name resolves against scope, aliases and static imports', () => {
  const code = `
    namespace Alpha { public class Box { public int Get() => 1; } }
    namespace Beta { public class Box { public static int N = 2; } }
    namespace Third {
      using Box = Alpha.Box;
      using B = Beta;
      using static Beta.Box;
      public class Test { public int Run() => new Box().Get() + B::Box.N + N; }
    }`;
  assert.equal(new CSharpInterpreter().create(code,'Third.Test').invoke('Run'),5);
});

test('one project session shares static state but isolates entry instances and other sessions',async ()=>{
  const files = [
    {path:'Shared.cs',source:'namespace Demo; static class Shared { public static int Total = Init(); }'},
    {path:'Writer.cs',source:`namespace Demo;
      class Writer {
        int n;
        public Writer(int seed) { n = seed; }
        public int Add() { Shared.Total += ++n; return n; }
      }`},
    {path:'Reader.cs',source:`namespace Demo;
      using System.Linq;
      class Reader { public int Read() => new[] { Shared.Total }.Sum(); }`}
  ];
  let starts = 0;
  const engine = new CSharpInterpreter({globals:{Init:()=>{ starts++; return 0; }}});
  const first = await engine.createSessionAsync(files);
  const second = await engine.createSessionAsync(files);
  assert.equal(starts,0);
  const a = first.create('Demo.Writer',1), b = first.create('Demo.Writer',2);
  const reader = first.create('Demo.Reader'), isolated = second.create('Demo.Reader');
  assert.equal(a.invoke('Add'),2);
  assert.equal(b.invoke('Add'),3);
  assert.equal(reader.invoke('Read'),5);
  assert.equal(starts,1);
  first.dispose();
  first.dispose();
  assert.throws(()=>a.invoke('Add'),/disposed/);
  assert.throws(()=>reader.invokeWhere('Read',()=>true),/disposed/);
  assert.throws(()=>first.create('Demo.Reader'),/disposed/);
  assert.equal(isolated.invoke('Read'),0);
  assert.equal(starts,2);
  second.dispose();
});

test('sessions never expose partial static state after initialization fails',()=>{
  let attempts = 0;
  const session = new CSharpInterpreter({globals:{Fail(){attempts++;throw Error('failed init');}}})
    .createSession('class Bad { static int X = Fail(); } class Good { int Run() => 3; }');
  assert.throws(()=>session.create('Bad'),/failed init/);
  assert.throws(()=>session.create('Bad'),/failed init/);
  assert.equal(attempts,1);
  assert.equal(session.create('Good').invoke('Run'),3);
  session.dispose();
});

test('invokeOnWhere filters public methods of objects from the same script before resolution',()=>{
  const registered = [];
  const engine = new CSharpInterpreter({globals:{Register:item=>registered.push(item)}});
  const code = `
    namespace Demo;
    class Base { public int Inherited() => 5; }
    class Observer : Base {
      int calls;
      public int Hi(object arg) => ++calls;
      public int Hi(int arg) => calls += 100;
      private int Hidden() => ++calls;
      public static int Static() => 10;
      public int Property { get { calls++; return 0; } }
    }
    class App { public void Start() { Register(new Observer()); } }
  `;
  const app = engine.create(code,'Demo.App');
  const other = engine.create(code,'Demo.App');
  app.invoke('Start');
  other.invoke('Start');
  const [observer,foreign] = registered;
  assert.equal(observer.Hi,undefined);
  const allow = (method,owner)=>owner==='Demo.Observer' && method.parameters[0]?.type==='object';
  assert.equal(app.invokeOnWhere(observer,'Hi',allow,1),1);
  assert.throws(()=>app.invokeOnWhere(observer,'Hi',()=>false,1),/No approved/);
  assert.throws(()=>app.invokeOnWhere(observer,'Hi',async ()=>true,1),/No approved/);
  for (const name of ['Static','Hidden','Property','Observer'])
    assert.throws(()=>app.invokeOnWhere(observer,name,()=>true),/Unknown method|No approved/);
  for (const value of [foreign,null,{get Hi(){throw Error('must not inspect');}}])
    assert.throws(()=>app.invokeOnWhere(value,'Hi',allow,1),/script instance/);
  assert.equal(app.invokeOnWhere(observer,'Inherited',(_,owner)=>owner==='Demo.Base'),5);
  assert.equal(app.invokeOnWhere(observer,'Hi',allow,1),2);
  app.dispose();
  assert.throws(()=>app.invokeOnWhere(observer,'Hi',allow,1),/disposed/);
  other.dispose();
});

test('invokeWhere checks the actual declared overloads before selection and never caches approval',()=>{
  const instance = new CSharpInterpreter().create(`
    namespace Demo;
    class App {
      int calls;
      [Export] public int Change(object x)=>1;
      public int Change(int x)=>++calls+10;
      public int Count()=>calls;
      public int Property { get { calls++; return 42; } }
      [Export] public static int Twice(int x)=>x*2;
    }`);
  const exported = (method,owner)=>owner==='Demo.App' &&
    method.modifiers.includes('public') && method.attributes.some(a=>a.name==='Export');
  assert.equal(instance.invoke('Change',7),11);
  assert.equal(instance.invokeWhere('Change',exported,7),1);
  assert.equal(instance.invokeWhere('Twice',exported,7),14);
  assert.throws(()=>instance.invokeWhere('Property',()=>true),/Unknown method/);
  assert.throws(()=>instance.invokeWhere('Change',()=>false,7),/No approved/);
  assert.throws(()=>instance.invokeWhere('Change',async ()=>true,7),/No approved/);
  assert.equal(instance.invoke('Count'),1);
  assert.equal(instance.invoke('Change',7),12);
  instance.dispose();
  assert.throws(()=>instance.invokeWhere('Change',exported,7),/disposed/);
});
