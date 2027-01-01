import assert from 'node:assert/strict';
import test from 'node:test';
import {CSharpInterpreter} from '../src/index.js';

function run(body) {
  const instance = new CSharpInterpreter().create('class Demo { object Run() {'+body+'} }');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

test('floating Equals and CompareTo treat NaN as equal and sort it below every non-NaN',()=>{
  for (const type of ['double','float']) {
    assert.equal(run(`
      var nan = ${type}.NaN;
      var other = ${type}.Parse("NaN");
      var neg = ${type}.NegativeInfinity;
      var zero = ${type}.NegativeZero;
      return $"{nan.Equals(other)}/{nan==other}/{nan.CompareTo(other)}/{nan.CompareTo(neg)}/{neg.CompareTo(nan)}/{zero.Equals(0)}/{zero.CompareTo(0)}";
    `),'True/False/0/-1/1/True/0');
  }
});

test('floating comparison widens scalars but requires matching boxed types',()=>{
  assert.equal(run(`
    object integral = 1;
    object boxed = 1d;
    object single = 1f;
    var n = 1d;
    return $"{n.Equals(1)}/{n.Equals(1f)}/{n.Equals(integral)}/{n.Equals(boxed)}/{n.Equals(single)}/{1f.Equals(1d)}/{n.CompareTo(null)}";
  `),'True/True/False/True/False/False/1');
  assert.equal(run(`
    try { return 1d.CompareTo((object)1); }
    catch (ArgumentException) { return 42; }
  `),42);
});

test('Single and Double classify signed zeros, infinities and normal or subnormal numbers',()=>{
  for (const type of ['double','float']) {
    assert.equal(run(`
      var epsilon = ${type}.Epsilon;
      var inf = ${type}.PositiveInfinity;
      var zero = ${type}.NegativeZero;
      return ${type}.IsNegative(zero) && !${type}.IsPositive(zero) && ${type}.IsPositive(0) &&
        ${type}.IsNegative(-inf) && ${type}.IsRealNumber(inf) && !${type}.IsRealNumber(${type}.NaN) &&
        ${type}.IsNormal(${type}.MaxValue) && ${type}.IsNormal(${type}.MinValue) &&
        !${type}.IsNormal(inf) && !${type}.IsNormal(epsilon) && !${type}.IsNormal(zero) &&
        ${type}.IsSubnormal(-epsilon) && !${type}.IsSubnormal(zero) && !${type}.IsSubnormal(${type}.NaN);
    `),true);
  }
  assert.equal(run('return Double.IsNegative(-0d) && Single.IsNegative(-0f);'),true);
  assert.equal(run('return float.IsSubnormal(float.Epsilon) && double.IsNormal(float.Epsilon);'),true);
});

test('floating integer and power tests keep the original precision and reject adjacent values',()=>{
  assert.equal(run(`
    return double.IsOddInteger(-3d) && float.IsEvenInteger(-2f) && float.IsInteger(float.NegativeZero) &&
      !double.IsInteger(double.PositiveInfinity) && !float.IsInteger(float.NaN) && !double.IsInteger(double.Pi) &&
      double.IsPow2(double.Epsilon) && float.IsPow2(float.Epsilon) && double.IsPow2(0.5) &&
      !double.IsPow2(0) && !double.IsPow2(-4) && !double.IsPow2(double.PositiveInfinity) &&
      !double.IsPow2(1.0000000000000002) && double.Tau == 2 * double.Pi && float.E > 2f;
  `),true);
});

test('Math.DivRem preserves signed remainders, named tuple elements and 64-bit precision',()=>{
  assert.equal(run(`
    var q = Math.DivRem(-17, 5, out var r);
    var pair = Math.DivRem(ulong.MaxValue, 4UL);
    var (a,b) = Math.DivRem(-17L,-5L);
    return $"{q} {r} {pair.Quotient} {pair.Remainder} {a} {b}";
  `),'-3 -2 4611686018427387903 3 3 -2');
  assert.equal(run('return Math.DivRem(9,2).Item1 / 2 + Math.DivRem(7,3).Item2;'),3);
  assert.equal(run('return Math.DivRem(long.MaxValue,2L,out var r);'),4611686018427387903n);
});

test('Math.DivRem throws catchable arithmetic exceptions without overwriting out arguments',()=>{
  assert.equal(run(`
    int r=12;
    try { Math.DivRem(1,0,out r); } catch (DivideByZeroException) { r++; }
    try { Math.DivRem(int.MinValue,-1,out r); } catch (OverflowException) { r++; }
    try { Math.DivRem(long.MinValue,-1L); } catch (OverflowException) { r++; }
    return r;
  `),15);
});

test('Math.BigMul returns exact widened products and high and low words',()=>{
  assert.equal(run('return Math.BigMul(int.MaxValue,int.MaxValue);'),4611686014132420609n);
  assert.equal(run('return Math.BigMul(uint.MaxValue,uint.MaxValue);'),18446744065119617025n);
  assert.equal(run(`
    var high = Math.BigMul(ulong.MaxValue,ulong.MaxValue,out ulong low);
    var signed = Math.BigMul(-5L,2L,out long rest);
    return $"{high} {low} {signed} {rest}";
  `),'18446744073709551614 1 -1 -10');
});

test('logarithms, roots and hyperbolic functions have floating-point results',()=>{
  assert.equal(run('return Math.Log2(8) / 2;'),1.5);
  assert.equal(run('return Math.Cbrt(-27);'),-3);
  assert.equal(run('return double.IsNaN(Math.Log(2,1)) && double.IsNaN(Math.Log(2,0));'),true);
  assert.equal(run(`
    return Math.Sinh(0) + Math.Cosh(0) + Math.Tanh(0)
         + Math.Asinh(0) + Math.Acosh(1) + Math.Atanh(0);
  `),1);
});

test('IEEE remainder resolves ties toward even quotients and preserves signed zero',()=>{
  assert.equal(run('return Math.IEEERemainder(7,2);'),-1);
  assert.equal(run('return Math.IEEERemainder(5,-2);'),1);
  assert.equal(run('return Math.IEEERemainder(-7,2);'),1);
  assert.equal(run('return Math.IEEERemainder(-4,2);'),-0);
  assert.equal(run('return double.IsNaN(Math.IEEERemainder(2,0));'),true);
});

test('Math rounding, truncation and clamping retain decimal precision and catch invalid ranges',()=>{
  assert.equal(run(`
    decimal amount = 9007199254740993.555m;
    var rounded = Math.Round(amount,2,MidpointRounding.ToEven);
    var whole = Math.Truncate(-amount);
    var clipped = Math.Clamp(amount,0m,9007199254740993.55m);
    return $"{rounded} {whole} {clipped}";
  `),'9007199254740993.56 -9007199254740993 9007199254740993.55');
  assert.equal(run(`
    int count=0;
    try { Math.Round(2.0,16); } catch (ArgumentOutOfRangeException) { count++; }
    try { Math.Clamp(3,5,4); } catch (ArgumentException) { count++; }
    return count;
  `),2);
});
