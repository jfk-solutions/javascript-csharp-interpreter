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

test('partial signatures resolve imported CLR spellings in the lexical scope of each part',()=>{
  assert.equal(run([
    {path:'Contract.cs',source:`partial class Test {
      public partial int Read(int size, string name, int[] values);
      public partial int Score(int? number);
      public int Run() => Read(name:"ab",size:5,values:[3,7]) + Score(number:1);
    }`},
    {path:'Body.cs',source:`using System;
      partial class Test {
        public partial int Read(Int32 count, String text, Int32[] data) => count + text.Length + data[1];
        public partial int Score(Nullable<Int32> n) => 6;
      }`}
  ]),20);
});

test('global System imports do not conflate nested type overloads or generic parameter names',()=>{
  assert.equal(run(`
    global using System;
    partial class Test {
      public class Int32 {}
      public partial int Pick(int value);
      public partial int Pick(Int32 item);
      public partial int Pick(Int32 target) => 7;
      public partial int Pick(System.Int32 number) => 3;
      public partial int Echo<String>(String data);
      public partial int Echo<T>(T arg) => 9;
      public int Run() => Pick(value:1) + Pick(item:new Int32()) + Echo<int>(data:2);
    }`),19);
});

test('an inner namespace import takes priority over an outer class name',()=>{
  assert.equal(run(`
    class Int32 {}
    namespace App {
      using System;
      partial class Test {
        public partial int Echo(int input);
        public partial int Echo(Int32 actual) => actual;
        public int Run() => Echo(input:6);
      }
    }`),6);
});

test('enclosing type parameters can shadow imported CLR types in a nested partial declaration',()=>{
  const {classes} = new CSharpInterpreter().parse(`
    using System;
    class Outer<Int32> {
      public partial class Inner {
        public partial int Pick(int value);
        public partial int Pick(Int32 item);
        public partial int Pick(Int32 target) => 7;
        public partial int Pick(System.Int32 number) => 3;
      }
    }`);
  assert.deepEqual(classes.find(c=>c.name==='Inner').methods.map(m=>m.parameters[0].definitionName),
    ['item','value']);
});

test('a type alias shadows a short CLR name when matching partial methods',()=>{
  assert.equal(run(`
    using System;
    using Int32 = System.String;
    partial class Test {
      public partial int Echo(string input);
      public partial int Echo(Int32 actual) => actual.Length;
      public int Run() => Echo(input:"abc");
    }`),3);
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
