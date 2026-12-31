import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function run(source) {
  const instance = new CSharpInterpreter().create(source,'Test');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

test('partial methods use declaration names and defaults but bind the implementation locals',()=>{
  assert.equal(run([
    {path:'Body.cs',source:`partial class Test {
      public partial int Pair(int y,int x) => y*100+x;
      public partial void Add(ref int y,int x) => y += x;
    }`},
    {path:'Contract.cs',source:`partial class Test {
      public partial int Pair(int left,int right=10);
      public partial void Add(ref int left,int right=3);
      public int Run() {
        int value = Pair(left:3);
        Add(left:ref value);
        return value + Pair(right:4,left:5);
      }
    }`}
  ]),817);
});

test('partial method inference maps named arguments before closing the generic method',()=>{
  assert.equal(run(`
    partial class Test {
      public partial string Inspect<T,U>(T left,U right);
      public partial string Inspect<T,U>(T right,U left) => typeof(T).Name + typeof(U).Name;
      public string Run() => Inspect(right:4,left:"ok");
    }`),'StringInt32');
});

test('partial method implementation-only names are unavailable at the call site',()=>{
  assert.throws(()=>run(`
    partial class Test {
      public partial int Echo(int input);
      public partial int Echo(int value) => value;
      public int Run() => Echo(value:7);
    }`),/Unknown method or wrong argument count: Echo/);
});

test('partial constructors and indexers expose the defining parameter names',()=>{
  assert.equal(run(`
    partial class Pair {
      int value;
      public partial Pair(int left,int right=9);
      public partial Pair(int y,int x) { value = y*10+x; }
      public partial int this[int left,int right] { get; }
      public partial int this[int y,int x] => value + y*10+x;
    }
    class Test {
      public int Run() => new Pair(left:2)[right:8,left:9];
    }`),127);
});
