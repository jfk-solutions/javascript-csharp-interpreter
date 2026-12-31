import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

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
