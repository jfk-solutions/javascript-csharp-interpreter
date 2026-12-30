import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function run(source) { return new CSharpInterpreter().create(source,'Test').invoke('Run'); }

test('computed properties, overloads, inheritance and named optional arguments', () => {
  assert.equal(run(`
    class Counter(int seed) {
      public int Value { get; set; } = seed;
      public virtual int Next(int n = 1) => Value += n;
    }
    class Special(int seed) : Counter(seed) {
      public int Double => Value * 2;
      public override int Next(int n = 1) => base.Next(n) + Double;
    }
    class Test {
      int F(string s) => 0;
      int F(int n) => n;
      int Run() {
        var c = new Special(2);
        return F(c.Next(n: 3)) + c.Next();
      }
    }`),33);
});

test('extension properties, methods, indexers and nested static types', () => {
  assert.equal(run(`
    class Box { public int N; }
    static class Extensions {
      extension(Box b) {
        public int Value { get => b.N; set => b.N = value; }
        public int this[int i] => b.N + i;
        public int Double() => b.Value * 2;
      }
    }
    class Test {
      class Limits { public const int Base = 3; }
      int Run() {
        Box b = new();
        b.Value = Test.Limits.Base;
        return b[1] + b.Double();
      }
    }`),10);
});

test('qualified script names, using aliases and static storage', () => {
  const code = `
    using Next = A.B.Counter;
    namespace A.B { static class Counter { public static int N = 1; } }
    class Test { int Run() { Next.N++; return A.B.Counter.N; } }`;
  assert.equal(run(code),2);
  assert.equal(run(code),2);
});

test('callbacks can be removed with the same method group', () => {
  assert.equal(run(`
    class Test {
      event Action Changed;
      int n;
      void Inc() => n++;
      int Run() {
        Changed += Inc; Changed?.Invoke();
        Changed -= Inc; Changed?.Invoke();
        return n;
      }
    }`),1);
});
