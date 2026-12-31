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
