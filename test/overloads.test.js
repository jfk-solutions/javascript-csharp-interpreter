import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import {decimal} from '../src/decimal.js';

function create(members) {
  return new CSharpInterpreter().create('class Sample {' + members + '}');
}

test('decimal overloads preserve exact values and never accept implicit binary fractions', t => {
  const script = create(`
    string Kind(System.Decimal amount) => "M";
    string Kind(double amount) => "D";
    string Kind(object amount) => "O";
    string Only(decimal amount) => "M";
    string Only(object amount) => "O";
    string Check(double? amount) => "D";
    string Check(string amount) => "S";
    string Check(object amount) => "O";
    string Run(decimal? amount) => Check(amount) + Only(1.0) + Only(1);
  `);
  t.after(()=>script.dispose());
  const amount = decimal('1.0000000000000000000000000001');
  assert.equal(script.invoke('Kind',amount),'M');
  assert.equal(script.invoke('Kind',0.25),'D');
  assert.equal(script.invoke('Kind',{toString(){ throw new Error('Untrusted conversion'); }}),'O');
  assert.throws(()=>script.invoke('Kind',1),/Ambiguous/);
  assert.equal(script.invoke('Run',amount),'OOM');
  assert.equal(script.invoke('Run',null),'OOM');
});

test('host bigint selects signed and unsigned 64-bit overloads by range', () => {
  const script = create(`
    string Kind(ulong n) => "ulong";
    string Kind(long n) => "long";
    string Kind(double n) => "double";
    string Kind(int n) => "int";
  `);
  assert.equal(script.invoke('Kind',42),'int');
  assert.equal(script.invoke('Kind',42n),'long');
  assert.equal(script.invoke('Kind',9223372036854775807n),'long');
  assert.equal(script.invoke('Kind',9223372036854775808n),'ulong');
  assert.equal(script.invoke('Kind',Number.MAX_SAFE_INTEGER + 1),'double');
});

test('numeric overloads prefer signed targets and restrict narrowing to constants', () => {
  const script = create(`
    string Wide(ulong n) => "U";
    string Wide(long n) => "L";
    string Narrow(byte n) => "B";
    string Narrow(sbyte n) => "S";
    string Narrow(object n) => "O";
    string Unsigned(ulong n) => "U";
    string Unsigned(object n) => "O";
    int Code(int n) => n;
    string Run() {
      int number = 1;
      long large = 1L;
      const int small = 1;
      return Wide(1U) + Narrow(1) + Narrow(200) + Narrow(number) + Narrow(small)
        + Unsigned(1L) + Unsigned(large) + Code('A');
    }
  `);
  assert.equal(script.invoke('Run'),'LSBOSUO65');
});

test('typed overloads beat object, including optional and widening conversions', () => {
  const script = create(`
    string F(object n) => "object";
    string F(double n) => "double";
    string F(long n) => "long";
    string F(string n, int index = 1) => "string";
    string G(double n) => "double";
    string G(int n) => "int";
    string Run() {
      double x = 1;
      return F(2) + F(2.5) + F("x") + G(x) + G(1);
    }
  `);
  assert.equal(script.invoke('Run'),'longdoublestringdoubleint');
  assert.equal(script.invoke('F',{}),'object');
  assert.equal(script.invoke('F',null),'string');
});

test('named arguments preserve evaluation order and optional defaults', () => {
  const script = create(`
    int counter;
    int Mix(int a, int b = 4, int c = 5) => a * 100 + b * 10 + c;
    int Run() => Mix(c: ++counter, a: ++counter);
    int Ordered() => Mix(a: 2, 1);
    int Invalid() => Mix(c: 2, 1, a: 3);
    int Duplicate() => Mix(a: 1, a: 2);
  `);
  assert.equal(script.invoke('Run'),241);
  assert.equal(script.invoke('Ordered'),215);
  assert.throws(()=>script.invoke('Invalid'),/wrong argument/);
  assert.throws(()=>script.invoke('Duplicate'),/wrong argument/);
});

test('params binds normal and expanded forms, preferring normal on equal conversions', () => {
  const script = create(`
    int Count(int x) => 100;
    int Count(params int[] xs) => xs.Length;
    int Run() => Count() + Count(7) + Count(2, 4, 6) + Count(xs: new[] { 1, 2 });
  `);
  assert.equal(script.invoke('Run'),105);
});

test('ref, out and in participate in overload selection and maintain aliasing', () => {
  const script = create(`
    void Bump(int n) => n++;
    void Bump(ref int n) => n++;
    void Set(out string n) => n = "text";
    void Set(out int n) => n = 7;
    int Read(int n) => 10;
    int Read(in int n) => 20;
    void Write(in int n) => n = 9;
    int Run() {
      int n = 1;
      Bump(n);
      Bump(ref n);
      Set(out int x);
      return Read(n) + Read(in n) + x + n;
    }
    void Invalid() { int n = 1; Write(in n); }
  `);
  assert.equal(script.invoke('Run'),39);
  assert.throws(()=>script.invoke('Invalid'),/assignment/i);
});

test('ambiguity is reported independently of declaration order', () => {
  const script = create(`
    int F(int a, long b) => 1;
    int F(long a, int b) => 2;
    int G(int a = 1) => 3;
    int G(string a = "x") => 4;
  `);
  assert.throws(()=>script.invoke('F',1,1),/Ambiguous/);
  assert.throws(()=>script.invoke('G'),/Ambiguous/);
});

test('generic identity conversion beats boxing and loses to an exact non-generic method', () => {
  const script = create(`
    int F(object x) => 1;
    int F<T>(T x) => 2;
    int F(int x) => 3;
    int Run() => F("abc") * 10 + F(9);
  `);
  assert.equal(script.invoke('Run'),23);
});

test('named constructor arguments and initializer arguments have separate scopes', () => {
  const script = create(`
    class Pair {
      public int Number;
      public Pair(int x, int y = 2) { Number = x * 10 + y; }
      public Pair(string text) : this(y: text.Length, x: 7) {}
    }
    int Run() => new Pair(y: 8, x: 3).Number + new Pair("abcd").Number;
  `);
  assert.equal(script.invoke('Run'),112);
});

test('more specific script classes and declared base variables select distinct methods', () => {
  const script = create(`
    class Base {}
    class Derived : Base {}
    int Read(Base instance) => 1;
    int Read(Derived instance) => 2;
    int Run() {
      Base item = new Derived();
      return 10 * Read(item) + Read(new Derived());
    }
  `);
  assert.equal(script.invoke('Run'),12);
});

test('nullable value-type dispatch respects the declared type even when a value is present', () => {
  const script = create(`
    int Read(int n) => 1;
    int Read(int? n) => 2;
    int Run(int? item) => 10 * Read(item) + Read(5);
  `);
  assert.equal(script.invoke('Run',3),21);
  assert.equal(script.invoke('Run',null),21);
});

test('literal suffixes distinguish numeric types and char from a string of length one', () => {
  const script = create(`
    string Kind(int n) => "i";
    string Kind(uint n) => "u";
    string Kind(long n) => "l";
    string Kind(ulong n) => "L";
    string Kind(char c) => "c";
    string Kind(string s) => "s";
    string Run() => Kind(1) + Kind(1U) + Kind(1L) + Kind(1UL) + Kind('x') + Kind("x");
  `);
  assert.equal(script.invoke('Run'),'iulLcs');
});
