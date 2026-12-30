import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function run(body,options) {
  return new CSharpInterpreter(options).create('class Demo { object Run() {' + body + '} }').invoke('Run');
}

test('update operators, bitwise operations, integer division and explicit conversions',()=>{
  assert.equal(run('int x=3; int y=x++; y <<= 2; return y | ++x;'),13);
  assert.equal(run('int x=5; return x/2;'),2);
  assert.equal(run('var x=2+3; return x/2;'),2);
  assert.equal(run('var x=5.0; return x/2;'),2.5);
  assert.equal(run('return 5/2.0;'),2.5);
  assert.equal(run('return (byte)0x1_ff;'),255);
});

test('checked and unchecked expressions enforce explicit numeric bounds',()=>{
  assert.equal(run('int x=256; return unchecked((byte)x);'),0);
  assert.equal(run('int x=256; try { return checked((byte)x); } catch (OverflowException) { return 7; }'),7);
  assert.equal(run('int x=2147483647; try { return checked(x+1); } catch (OverflowException) { return 7; }'),7);
});

test('failed compound patterns discard provisional bindings',()=>{
  assert.equal(run('if ([2,3] is [var x, 0]) return 0; return x;', {globals:{x:5}}),5);
  assert.equal(run('int i=0; while (++i is int n && n < 3) {} return i;'),3);
});

test('null conditional chains skip index and call arguments, coalescing assignment is lazy',()=>{
  let count = 0;
  assert.equal(run('var x = Get()?.Read(Next())[Next()] ?? "ok"; x ??= Next(); return x;', {
    globals:{Get:()=>{count++; return null;},Next:()=>assert.fail('unexpected side effect')}
  }),'ok');
  assert.equal(count,1);
});

test('null conditional assignment resolves the target once and skips the right side',()=>{
  const target = {Value:4};
  let count = 0;
  assert.equal(run('Read()?.Value += 2; Read()?.Value = Next(); return Read()?.Value;',{
    globals:{Read:()=>++count === 2 ? null : target, Next:()=>assert.fail('unexpected side effect')}
  }),6);
  assert.equal(count,3);
});

test('array construction, slicing, list patterns and collection expressions',()=>{
  assert.equal(run(`
    int[] a = [1,2,3];
    a[^1]++;
    var b = [0, ..a[1..], 5];
    return b switch { [0, ..var middle, 5] => middle[0] + middle[^1], _ => -1 };
  `),6);
  assert.equal(run('var a = new int[2,3]; a[1,2]++; return a[1,2]+a[0,0];'),1);
  assert.throws(()=>run('return new int[100000,100000];',{maxSteps:100}),/Step limit/);
});

test('anonymous members, property and relational patterns, interpolation',()=>{
  assert.equal(run(`
    var v = new { Count = 2 };
    return v switch {
      { Count: >= 2 and < 5 } x when x.Count != 3 => $"{{{x.Count,3}}}",
      _ => "no"
    };
  `),'{  2}');
});

test('closures share captured variables, dispose invalidates callbacks',()=>{
  const instance = new CSharpInterpreter().create(`
    class Example {
      object Run() {
        int n = 0;
        Func<int,int> add = x => n += x;
        return add;
      }
    }`);
  const add = instance.invoke('Run');
  assert.equal(add(3),3);
  assert.equal(add(4),7);
  instance.dispose();
  assert.throws(()=>add(5),/disposed/);
});

test('explicit host access is required even in expressions and pattern matching',()=>{
  for (const body of ['return a.constructor;', 'return a is { __proto__: var p };','return +a;'])
    assert.throws(()=>run(body,{globals:{a:{}}}),/Unavailable|scalar/);
});

test('lambda defaults, params, explicit result types and references',()=>{
  assert.equal(run(`
    var half = int (int x = 5) => x/2;
    var size = (params int[] xs) => xs.Length;
    var add = (ref int x) => x += size(4,5,6);
    int n = half();
    add(ref n);
    return n;
  `),5);
});

test('unsafe expressions fail before evaluating side effects',()=>{
  for (const body of ['return *Get();','return &Get();','return Get()->Value;', 'return stackalloc int[Get()];'])
    assert.throws(()=>run(body,{globals:{Get:()=>assert.fail('unexpected side effect')}}),/Unsafe/);
});

test('script-defined operators apply to direct and compound operations',()=>{
  const instance = new CSharpInterpreter().create(`
    class Demo {
      int Value;
      public static Demo operator +(Demo a, Demo b) => new Demo { Value = a.Value + b.Value };
      public static Demo operator -(Demo a) => new Demo { Value = -a.Value };
      public int Run() {
        var a = new Demo { Value = 1 };
        a += new Demo { Value = 2 };
        return (-a).Value;
      }
    }
  `);
  assert.equal(instance.invoke('Run'),-3);
});

test('collection constructor arguments and spreads use the target collection',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Demo {
      int Run() {
        HashSet<int> values = [2,3];
        List<int> items = [with(8), 1, ..values, 4];
        items.Add(5);
        return items.Count + items[1];
      }
    }
  `);
  assert.equal(instance.invoke('Run'),7);
});

test('record positional patterns and with expressions preserve the original',()=>{
  const instance = new CSharpInterpreter().create(`
    record Point(int X, int Y);
    class Demo {
      int Run() {
        var a = new Point(2, 1);
        var b = a with { Y = 4 };
        return b switch { Point(var x, var y) => x + y + a.Y, _ => 0 };
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),7);
});

test('union case patterns bind the stored value',()=>{
  const instance = new CSharpInterpreter().create(`
    union Result(int, string);
    class Demo {
      int Run(object value) {
        var r = new Result(value);
        return r switch { int n => n, string text => text.Length, _ => -1 };
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run',8),8);
  assert.equal(instance.invoke('Run','abc'),3);
});
