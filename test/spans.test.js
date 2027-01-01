import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

function run(body,options) {
  const instance = new CSharpInterpreter(options).create(`
    using System;
    struct Point { public int X; public void Move() { X++; } }
    class Box { public int X; }
    class Demo { public string Run() { ${body} } }
  `,'Demo');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

test('array-backed Fill and Clear give each struct slot independent storage',()=>{
  assert.equal(run(`
    var p = new Point { X = 9 };
    var items = new Point[3];
    Span<Point> view = items;
    view.Fill(p);
    p.X = 10;
    view[0].Move();
    ReadOnlySpan<Point> read = items;
    read[1].Move();
    var before = $"{view[0].X}/{view[1].X}/{view[2].X}/{p.X}";
    view.Slice(1).Clear();
    view[2].X = 9;
    return $"{before}/{view[1].X}/{view[2].X}";
  `),'10/9/9/10/0/9');
});

test('assigning through a span or a ref copies the struct but retains the element location',()=>{
  assert.equal(run(`
    var p = new Point { X = 9 };
    var items = new Point[2];
    Span<Point> view = items;
    view[0] = p;
    ref Point alias = ref view[1];
    alias = p;
    p.X = 3;
    alias.X++;
    return $"{items[0].X}/{items[1].X}/{p.X}";
  `),'9/10/3');
});

test('read-only reference spans retain shared class instances',()=>{
  assert.equal(run(`
    var boxes = new Box[2];
    Span<Box> view = boxes;
    view.Fill(new Box { X = 5 });
    ReadOnlySpan<Box> read = view;
    read[0].X++;
    return $"{boxes[1].X}/{object.ReferenceEquals(boxes[0],boxes[1])}";
  `),'6/True');
});

test('Reverse moves boxes with their original types and Fill boxes a value once',()=>{
  assert.equal(run(`
    var p = new Point { X = 9 };
    var items = new object[4];
    Span<object> view = items;
    view.Fill(p);
    p.X = 3;
    view[2] = p;
    p.X = 4;
    view[3] = 3L;
    view.Reverse();
    return $"{items[0] is long}/{((Point)items[1]).X}/{((Point)items[2]).X}/{object.ReferenceEquals(items[2],items[3])}";
  `),'True/3/9/True');
});

test('Reverse operates in place on writable slices and honors the execution budget',()=>{
  assert.equal(run(`
    Span<char> text = stackalloc char[] {'a','b','c','d','e'};
    text[1..^1].Reverse();
    text[..0].Reverse();
    return text.ToString();
  `),'adcbe');
  assert.throws(()=>run('ReadOnlySpan<char> text = "abc"; text.Reverse(); return "";'),/Read-only span/);
  assert.throws(()=>run('Span<int> values = data; values.Reverse(); return "";',
    {maxSteps:100,globals:{data:Array(500).fill(0)}}),/Step limit/);
});
