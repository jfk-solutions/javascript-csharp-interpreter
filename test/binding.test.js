import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('host bigint arguments retain integer precision and use compact values when safe', () => {
  const instance = new CSharpInterpreter().create(`
    class Handler {
      long Echo(long value) => value;
      ulong Unsigned(System.UInt64 value) => value;
      double Widen(double value) => value;
      long Last(params long[] items) => items[items.Length - 1];
    }`);
  assert.equal(instance.invoke('Echo',42n),42);
  assert.equal(instance.invoke('Echo',9007199254740991n),Number.MAX_SAFE_INTEGER);
  assert.equal(instance.invoke('Echo',9007199254740992n),9007199254740992n);
  assert.equal(instance.invoke('Echo',-9223372036854775808n),-9223372036854775808n);
  assert.equal(instance.invoke('Unsigned',42n),42);
  assert.equal(instance.invoke('Unsigned',18446744073709551615n),18446744073709551615n);
  assert.equal(instance.invoke('Widen',9007199254740993n),9007199254740992);
  assert.equal(instance.invoke('Last',42n,9007199254740993n),9007199254740993n);
  assert.throws(()=>instance.invoke('Echo',9223372036854775808n),/wrong argument/);
  assert.throws(()=>instance.invoke('Unsigned',-1n),/wrong argument/);
  assert.throws(()=>instance.invoke('Unsigned',18446744073709551616n),/wrong argument/);
});

test('constructed types participate in overload selection for temporaries and locals', () => {
  const instance = new CSharpInterpreter().create(`
    class Box<T> {}
    class Handler {
      int Read(Box<int> box) => 1;
      int Read(Box<string> box) => 2;
      int Read(object box) => 3;
      int Run() {
        Box<string> text = new();
        return Read(new Box<int>()) * 100 + Read(text) * 10 + Read(new Box<bool>());
      }
      int Missing() => Read(null);
    }`, 'Handler');
  assert.equal(instance.invoke('Run'),123);
  assert.throws(()=>instance.invoke('Missing'),/Ambiguous/);
});

test('nested generic argument aliases and ref types retain their shape', () => {
  const instance = new CSharpInterpreter().create(`
    class Pair<T,U> {}
    class Box<T> {}
    class Handler {
      int Read(ref Pair<Box<System.Int32>, string> pair) => 1;
      int Read(ref Pair<Box<string>, string> pair) => 2;
      int Run() {
        Pair<Box<int>, string> first = new();
        Pair<Box<string>, string> second = new();
        return Read(ref first) * 10 + Read(ref second);
      }
    }`, 'Handler');
  assert.equal(instance.invoke('Run'),12);
});

test('two List overloads distinguish element types despite shared representation', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Handler {
      int Read(List<string> items) => 1;
      int Read(List<int> items) => 2;
      int Run() {
        var numbers = new List<int>();
        return Read(numbers) * 10 + Read(new List<string>());
      }
    }`);
  assert.equal(instance.invoke('Run'),21);
});
