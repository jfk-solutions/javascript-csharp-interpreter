import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
using System;
using System.Linq;
using System.Collections.Generic;
public class Factory {
    int bias = 999;
    public int Replay(int seed) {
        int bias = seed;
        int cutoff = 4;
        var q = Enumerable.Range(1,48).Where(n => n > cutoff).Select(n => n+bias);
        int first = q.Sum();
        bias = -seed;
        cutoff = 44;
        return first*1000 + q.Sum();
    }
    public int Midway(int bias) {
        var q = Enumerable.Range(1,42).Select(x => x+bias);
        int count = 0, total = 0;
        foreach (var value in q) {
            total += value;
            if (++count == 32) bias *= 2;
        }
        return total;
    }
    public Func<int,int> Make(int bias) => x => x*bias;
    public int Nested(int offset) => Enumerable.Range(1,4).Sum(x =>
        Enumerable.Range(1,36).Sum(y => x+y+offset));
    public int Typed(int offset) {
        Func<int,int> scale = n => n*offset;
        Func<int,bool> keep = n => n%offset == 0;
        var q = Enumerable.Range(1,64).Where(keep).Select(scale);
        int first = q.Sum();
        offset = 8;
        return first+q.Sum();
    }
    public long Wide(long bias) => Enumerable.Range(1,40).Sum(x => x*bias);
    public double Fraction(double bias) => Enumerable.Range(1,40).Average(x => x+bias);
    public int Box(int n) {
        object value = n;
        var q = Enumerable.Range(1,40).Select(x => value is int i ? x+i : x);
        int first = q.Sum();
        value = (long)n;
        return first-q.Sum();
    }
    public double Mixed() {
        dynamic bias = 2;
        var q = Enumerable.Range(1,40).Select(x => x+bias);
        double first = q.ToArray()[39];
        bias = 0.25;
        return first+q.ToArray()[39];
    }
    public IEnumerable<int> Query(int bias) => Enumerable.Range(1,40).Select(x => x+bias);
}
public class Consumer {
    public int Apply(Func<int,int> f) => Enumerable.Range(1,40).Sum(f);
    public int Total(IEnumerable<int> q) => q.Sum();
    public int At(IEnumerable<int> q) => q.ElementAt(3);
}
`;

async function both(run) {
  for (const diagnostics of [false,true]) {
    const session = await new CSharpInterpreter({diagnostics}).createSessionAsync(source);
    try { run(session.create('Factory'),session); }
    finally { session.dispose(); }
  }
}

test('warm Where and Select re-read shadowing locals on replay and within one enumeration',()=>both(app=>{
  for (const seed of [2,-4,0,9,1]) {
    // Sum 5..48 with the initial offset, then 45..48 with its negation.
    assert.equal(app.invoke('Replay',seed),(1166+44*seed)*1000+186-4*seed);
    // The last ten of 42 elements see the doubled offset.
    assert.equal(app.invoke('Midway',seed),903+52*seed);
  }
}));

test('typed selectors and predicates share a live parameter after both have warmed up',()=>both(app=>{
  // The repeated query always ends with 8*(8+16+...+64).
  assert.equal(app.invoke('Typed',1),2080+2304);
  assert.equal(app.invoke('Typed',2),2112+2304);
  assert.equal(app.invoke('Typed',4),2176+2304);
}));

test('nested lambdas resolve the current outer parameter and the enclosing method argument',()=>both(app=>{
  // Four inner sums of 1..36 plus 36*(1+2+3+4) and the captured offset.
  for (const offset of [1,-8,0,42])
    assert.equal(app.invoke('Nested',offset),3024+144*offset);
}));

test('long, double, boxed and changing dynamic captures retain their original semantics',()=>both(app=>{
  // A small JS number may still be a C# long or double.
  assert.equal(app.invoke('Wide',2),1640);
  assert.equal(app.invoke('Wide',1_000_000_000),820_000_000_000);
  assert.equal(app.invoke('Fraction',1),21.5);
  assert.equal(app.invoke('Fraction',0.25),20.75);
  assert.equal(app.invoke('Box',3),120);
  assert.equal(app.invoke('Box',-7),-280);
  assert.equal(app.invoke('Mixed'),82.25);
}));

test('escaped delegates and projections retain their own invocation and entry lifetime',()=>both((a,session)=>{
  const b = session.create('Factory'), sink = session.create('Consumer');
  const first = a.invoke('Make',2);
  assert.equal(sink.invoke('Apply',first),1640);
  const second = a.invoke('Make',-3), sibling = b.invoke('Make',4);
  const left = a.invoke('Query',7), right = b.invoke('Query',-5);
  for (let i=0;i<3;i++) {
    assert.equal(sink.invoke('Apply',second),-2460);
    assert.equal(sink.invoke('Apply',sibling),3280);
    assert.equal(sink.invoke('Apply',first),1640);
    assert.equal(sink.invoke('Total',left),1100);
    assert.equal(sink.invoke('At',left),11);
    assert.equal(sink.invoke('Total',right),620);
  }
  a.dispose();
  assert.throws(()=>first(2),/disposed/i);
  assert.throws(()=>sink.invoke('Apply',second),/disposed/i);
  assert.throws(()=>sink.invoke('Total',left),/disposed/i);
  assert.throws(()=>sink.invoke('At',left),/disposed/i);
  assert.equal(sink.invoke('Apply',sibling),3280);
  assert.equal(sink.invoke('Total',right),620);
}));
