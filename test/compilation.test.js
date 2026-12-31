import test from 'node:test';
import assert from 'node:assert/strict';
import {parse,CSharpInterpreter} from '../src/index.js';

const files = (...sources)=>sources.map((source,i)=>({path:i+'.cs',source}));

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
