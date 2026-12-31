import assert from 'node:assert/strict';
import test from 'node:test';
import {CSharpInterpreter} from '../src/index.js';

function run(body) {
  const instance = new CSharpInterpreter().create('class Demo { object Run() {'+body+'} }');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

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
