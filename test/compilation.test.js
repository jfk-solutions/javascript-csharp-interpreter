import test from 'node:test';
import assert from 'node:assert/strict';
import {parse,CSharpInterpreter} from '../src/index.js';

const files = (...sources)=>sources.map((source,i)=>({path:i+'.cs',source}));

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
