import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('wide integers round to double before comparisons but keep precision against long', t=>{
  const app = new CSharpInterpreter().create(`
    class Probe {
      public bool Compare(long x,double y) => x==y && y==x && x<=y && !(y<x);
      public bool Exact(long x,long y) => x!=y && x>y;
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Compare',9007199254740993n,9007199254740992),true);
  assert.equal(app.invoke('Exact',9007199254740993n,9007199254740992n),true);
  assert.equal(app.invoke('Compare',9007199254740993n,NaN),false);
});

test('integral-valued double arithmetic retains its type for overloads and inferred locals', t => {
  const app = new CSharpInterpreter({diagnostics:true}).create(`
    class Probe {
      string Pick(int n) => "i";
      string Pick(double n) => "d";
      public string Run(double x) =>
        Pick(x+x) + Pick(x-2) + Pick(2*x) + Pick(x/2) + Pick(x%2) + Pick(5/2);
      public string Mixed(System.Double x) {
        var local = (x + 2L) / 2;
        return Pick(local) + Pick(2f+x) + Pick(8d/2d) + Pick(checked(x*x));
      }
    }`);
  t.after(() => app.dispose());
  assert.equal(app.invoke('Run', 2), 'dddddi');
  assert.equal(app.invoke('Mixed', 2), 'dddd');
});

test('double type hints preserve fractional division, signed zero and nonfinite arithmetic', t => {
  const app = new CSharpInterpreter({diagnostics:true}).create(`
    class Probe {
      public double Divide(double n, double d) => checked((n+0)/d);
      public double Remainder(double n, int d) => n%d;
      public double Compound(double n, int d) { n/=d; return n; }
    }`);
  t.after(() => app.dispose());
  assert.equal(app.invoke('Divide', 3, 2), 1.5);
  assert.equal(app.invoke('Divide', 1, -0), -Infinity);
  assert.equal(app.invoke('Divide', 0, 0), NaN);
  assert.equal(app.invoke('Remainder', -4, 2), -0);
  assert.equal(app.invoke('Remainder', 3, 0), NaN);
  assert.equal(app.invoke('Compound', 3, 2), 1.5);
  assert.equal(app.invoke('Compound', 1, 0), Infinity);
});
