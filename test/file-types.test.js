import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const file = (path,source)=>({path,source});

test('same-named file types and nested generics resolve in their own file',()=>{
  const files = ['A','B'].map((name,i)=>file(name+'.cs',`
    namespace Domain;
    file class Helper<T> {
      public class Nested { public static int Value() => ${i+1}; }
    }
    class ${name} {
      public static int Get() => Helper<int>.Nested.Value();
      public static int Qualified() => Domain.Helper<int>.Nested.Value();
    }
  `));
  files.push(file('Test.cs',`
    using Domain;
    class Test {
      int Run() => A.Get()*1000 + B.Get()*100 + A.Qualified()*10 + B.Qualified();
    }
  `));
  assert.equal(new CSharpInterpreter().create(files,'Test').invoke('Run'),1212);
});

test('a file type shadows a shared type in its file alone',async()=>{
  const files = [
    file('A.cs',`file class Helper { public int Get() => 3; }
      class A { public static int Read() => new Helper().Get(); }`),
    file('B.cs',`class Helper { public int Get() => 8; }
      class B { int Run() => A.Read()*10 + new Helper().Get(); }`)
  ];
  assert.equal((await new CSharpInterpreter().createAsync(files,'B')).invoke('Run'),38);
});

test('file types are hidden from host entry selection and other files',()=>{
  const files = [
    file('Local.cs',`namespace Hidden;
      file class Helper { public static int Read() => 1; public class Child {} }`),
    file('Test.cs',`using Hidden;
      class Test {
        int Short() => Helper.Read();
        int Qualified() => Hidden.Helper.Read();
        object Nested() => new Hidden.Helper.Child();
      }`)
  ];
  const interpreter = new CSharpInterpreter();
  for (const name of ['Helper','Hidden.Helper','Hidden.Helper.Child'])
    assert.throws(()=>interpreter.create(files,name),/Expected one matching class/);
  const script = interpreter.create(files);
  for (const method of ['Short','Qualified','Nested'])
    assert.throws(()=>script.invoke(method),/Helper|Child/);
});

test('local namespace imports do not make a short name visible in other files',()=>{
  const files = [
    file('Lib.cs','namespace Lib; class Item { public static int Read() => 7; }'),
    file('Imported.cs','using Lib; class Imported { public static int Get() => Item.Read(); }'),
    file('Test.cs','class Test { int Run() => Imported.Get(); int Invalid() => Item.Read(); }')
  ];
  const script = new CSharpInterpreter().create(files,'Test');
  assert.equal(script.invoke('Run'),7);
  assert.throws(()=>script.invoke('Invalid'),/Item/);
});

test('single-source file type remains available as an explicit entry',()=>{
  const script = new CSharpInterpreter().create('file class Test { int Run() => 1; }','Test');
  assert.equal(script.invoke('Run'),1);
});

test('file visibility follows the containing type arity',()=>{
  const files = [
    file('Types.cs',`namespace N;
      file class Helper<T> { public class Nested {} }
      class Helper { public class Ordinary { public int Get() => 5; } }`),
    file('Test.cs','class Test { int Run() => new N.Helper.Ordinary().Get(); }')
  ];
  assert.equal(new CSharpInterpreter().create(files,'Test').invoke('Run'),5);
});
