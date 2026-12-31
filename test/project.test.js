import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const file = (path,source) => ({path,source});
const analyze = files => new CSharpInterpreter().analyzeProject(files);

test('using static chooses the innermost matching import without initializing unrelated types',()=>{
  const input = [
    file('outer.cs','static class Outer { public static int Read()=>1; }'),
    file('inner.cs','namespace N; static class Inner { public static int Read()=>2; }'),
    file('unused.cs','static class Other { static Other() { Host.Fail(); } }'),
    file('app.cs',`using static Outer; namespace N;
      using static Other; using static Inner;
      class App { public int Run()=>Read(); }`)
  ];
  assert.deepEqual(analyze(input).dependencies('N.App').files,['app.cs','inner.cs']);
  const app = new CSharpInterpreter().create(input,'N.App');
  try { assert.equal(app.invoke('Run'),2); } finally { app.dispose(); }
});

test('absolute expressions and type references ignore shadowing locals and namespaces',()=>{
  const input = [
    file('root.cs','namespace A; class Item { public static int N => 2; public int Read() => 3; }'),
    file('shadow.cs','namespace Scope.A; class Item { public static int N => 5; public int Read() => 7; }'),
    file('app.cs',`namespace Scope; class App {
      public int Run() { int A = 10; return A + global::A.Item.N + new global::A.Item().Read(); }
    }`)
  ];
  assert.deepEqual(analyze(input).dependencies('Scope.App').files,['app.cs','root.cs']);
  const script = new CSharpInterpreter().create(input,'Scope.App');
  try { assert.equal(script.invoke('Run'),15); } finally { script.dispose(); }
});

test('global aliases, static imports and type patterns include contributing files', () => {
  const project = analyze([
    file('imports.cs','global using Pick = Model.Result; global using static Model.Factory;'),
    file('tools.cs','namespace Model; static class Factory { public static object Make() => null; }'),
    file('types.cs','namespace Model; class Result {} class Token {}'),
    file('app.cs','class App { object Run() => Make() is Model.Token t ? new Pick() : null; }')
  ]);
  assert.deepEqual(project.dependencies('App'),{
    types:['App','Model.Factory','Model.Result','Model.Token'],files:['app.cs','imports.cs','tools.cs','types.cs']
  });
});

test('a method type parameter hides an unrelated class of the same name', () => {
  const project = analyze([file('app.cs','class App { T Run<T>(T value, List<T> items) => value; }'),file('other.cs','class T {}')]);
  assert.deepEqual(project.dependencies('App'),{types:['App'],files:['app.cs']});
});

test('a global alias inside a generic container keeps the import file', () => {
  const project = analyze([
    file('imports.cs','global using Pick = Model.Result;'),
    file('types.cs','namespace Model; class Result {}'),
    file('app.cs','class App { List<Pick[]> items; }')
  ]);
  assert.deepEqual(project.dependencies('App'),{
    types:['App','Model.Result'],files:['app.cs','imports.cs','types.cs']
  });
});

test('dependency selection follows base classes and field types transitively without executing scripts', () => {
  let calls = 0;
  const interpreter = new CSharpInterpreter({globals:{Host:{Touch() { calls++; return 1; }}}});
  const project = interpreter.analyzeProject([
    file('z.cs', 'namespace Demo; class App : Model.Base { static int x = Host.Touch(); }'),
    file('mid.cs', 'namespace Model; class Base : Root { public Data Data = new Data(); }'),
    file('a.cs', 'namespace Model; class Root {} class Data { public Data() { Host.Touch(); } }'),
    file('unused.cs', 'namespace Demo; class Other { App app = new App(); }')
  ]);
  assert.deepEqual(project.dependencies('Demo.App'), {
    types:['Demo.App','Model.Base','Model.Data','Model.Root'],
    files:['a.cs','mid.cs','z.cs']
  });
  assert.equal(calls,0);
});

test('partial declarations keep separate aliases and include every contributing file', () => {
  const files = [
    file('right.cs', 'using Pick = Blue.Token; namespace Demo; partial class App { object Right() => new Pick(); }'),
    file('left.cs', 'using Pick = Red.Token; namespace Demo; partial class App { object Left() => new Pick(); }'),
    file('empty.cs', 'namespace Demo; partial class App {}'),
    file('tokens.cs', 'namespace Red { class Token {} } namespace Blue { class Token {} }'),
    file('other.cs', 'namespace Other; class Token {}')
  ];
  const expected = {
    types:['Blue.Token','Demo.App','Red.Token'],
    files:['empty.cs','left.cs','right.cs','tokens.cs']
  };
  assert.deepEqual(analyze(files).dependencies('Demo.App'),expected);
  assert.deepEqual(analyze([...files].reverse()).dependencies('Demo.App'),expected);
});

test('an imported extension contributes its declaring type and its own dependencies', () => {
  const project = analyze([
    file('app.cs','using Visible; namespace Demo; class App { int Run(int n) => n.DoubleIt(); }'),
    file('ext.cs',`namespace Visible;
      static class Numbers { public static int DoubleIt(this int n) => Factor.Get() * n; }`),
    file('factor.cs','namespace Visible; static class Factor { public static int Get() => 2; }'),
    file('hidden.cs',`namespace Hidden;
      static class Other { public static int DoubleIt(this int n) => n + n; }`),
    file('extra.cs','namespace Visible; static class Extra { public static int Triple(this int n) => n * 3; }')
  ]);
  assert.deepEqual(project.dependencies('Demo.App'), {
    types:['Demo.App','Visible.Factor','Visible.Numbers'],
    files:['app.cs','ext.cs','factor.cs']
  });
});

test('locals and parameters shadow type names without hiding explicit type references', () => {
  const project = analyze([
    file('types.cs','namespace Demo; class Counter {} class Label {} class Helper {}'),
    file('app.cs',`namespace Demo;
      class App {
        int Count(string Label) { int Counter = Label.Length; return Counter; }
        object Build() { string Helper = "Counter"; return new Demo.Helper(); }
      }`)
  ]);
  assert.deepEqual(project.dependencies('Demo.App'), {
    types:['Demo.App','Demo.Helper'], files:['app.cs','types.cs']
  });
});

test('cyclic references terminate and unrelated types in the same file stay out of the result', () => {
  const project = analyze([
    file('nodes.cs','namespace Demo; class Node { public App? Owner; } class Unused { public Extra? Link; }'),
    file('app.cs','namespace Demo; class App { public Node? Head; public Node? Tail; }'),
    file('other.cs','namespace Demo; class Extra {}')
  ]);
  assert.deepEqual(project.dependencies('Demo.App'), {
    types:['Demo.App','Demo.Node'], files:['app.cs','nodes.cs']
  });
  assert.deepEqual(project.dependencies('Demo.Extra'),{types:['Demo.Extra'],files:['other.cs']});
});

test('an ambiguous short root name requires qualification', () => {
  const project = analyze([
    file('a.cs','namespace A; class App {}'),
    file('b.cs','namespace B; class App {}')
  ]);
  assert.throws(() => project.dependencies('App'),/ambiguous/i);
  assert.deepEqual(project.dependencies('B.App'),{types:['B.App'],files:['b.cs']});
});

test('ambiguous imported types are not silently chosen by file order', () => {
  const files = [
    file('app.cs','using A; using B; namespace Demo; class App { object New() => new Service(); }'),
    file('a.cs','namespace A; class Service {}'),
    file('b.cs','namespace B; class Service {}')
  ];
  assert.throws(() => analyze(files).dependencies('Demo.App'),/ambiguous/i);
});
