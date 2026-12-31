import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

test('Console renders records with the same computed values as interpolation',()=>{
  const output = [];
  run(`
    using System;
    record SampleValue(int X) { public int Twice => X * 2; }
    class Sample { void Run() => Console.WriteLine(new SampleValue(4)); }
  `,{write:text=>output.push(text)});
  assert.equal(output.join('').trim(),'SampleValue { X = 4, Twice = 8 }');
});

function run(source,options) {
  const instance = new CSharpInterpreter(options).create(source,'Sample');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

test('record ToString reads public properties and fields in declaration order', () => {
  assert.equal(run(`
    record R(int X) {
      public int Y => 2 * X;
      public int Visible = 4;
      public static int Shared = 8;
      private int Secret = 0;
      public int PrivateRead { private get; set; } = 7;
      public int WriteOnly { set {} }
      public int this[int i] => i;
      public string? Tag { get; init; }
    }
    class Sample { string Run() => new R(3).ToString(); }
  `),'R { X = 3, Y = 6, Visible = 4, PrivateRead = 7, Tag =  }');
});

test('record rendering evaluates each getter once per use, including concatenation', () => {
  assert.equal(run(`
    record Counted { private int n; public int Counter => ++n; }
    class Sample {
      string Run() {
        var value = new Counted();
        return value.ToString() + "|" + value;
      }
    }
  `),'Counted { Counter = 1 }|Counted { Counter = 2 }');
});

test('base record members dispatch virtual properties and distinguish hiding', () => {
  assert.equal(run(`
    record Root(int X) { public virtual int Next => X + 1; }
    record Child(int X, int Y) : Root(X) { public override int Next => 9; }
    record Hidden(int Q) : Root(Q) { public new int Next => 8; }
    class Sample {
      string Run() => new Child(1,2).ToString() + "|" + new Hidden(1).ToString();
    }
  `),'Child { X = 1, Next = 9, Y = 2 }|Hidden { X = 1, Next = 2, Q = 1, Next = 8 }');
});

test('interpolation renders empty records, nested record structs and custom ToString', () => {
  assert.equal(run(`
    record Empty();
    record struct Pack<T>(T Value);
    record Fancy(int N) { public override string ToString() => "id:" + N; }
    record Box(Pack<Fancy> Item, bool Active);
    class Sample {
      string Run() {
        var box = new Box(new Pack<Fancy>(new Fancy(3)),false);
        return $"{new Empty()}|{box}|{31:X2}";
      }
    }
  `),'Empty { }|Box { Item = Pack { Value = id:3 }, Active = False }|1F');
});

test('record members use array type names and script ToString implementations', () => {
  assert.equal(run(`
    record R(int[] Values, Node N, Tag Label);
    class Node {}
    class Tag { public override string ToString() => "tag"; }
    class Sample { string Run() => new R(new[]{1,2}, new Node(), new Tag()).ToString(); }
  `),'R { Values = System.Int32[], N = Node, Label = tag }');
});

test('record formatting respects execution depth and never invokes host coercion', () => {
  assert.throws(()=>run(`
    record Loop { public Loop Next => this; }
    class Sample { string Run() => new Loop().ToString(); }
  `,{maxDepth:12}),/depth limit/);
  let calls = 0;
  const foreign = {toString(){ calls++; },ToString(){ calls++; },valueOf(){ calls++; }};
  assert.throws(()=>run(`
    record R(object Value);
    class Sample { string Run() => new R(Foreign).ToString(); }
  `,{globals:{Foreign:foreign}}),/Expected a scalar/);
  assert.equal(calls,0);
});
