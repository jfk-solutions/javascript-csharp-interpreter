import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

test('conditional numeric conversions are independent of the selected arm',t=>{
  const app = new CSharpInterpreter().create(`
    class App {
      string P(int n) => "int";
      string P(byte n) => "byte";
      string P(byte? n) => "byte?";
      string P(int? n) => "int?";
      string P(uint n) => "uint";
      string Run(bool left) {
        byte n = 2;
        object boxed = left ? 1 : 2.0;
        return P(left ? 1 : n) + "/" + P(left ? 1 : (byte?)2) + "/" +
          P(left ? 1 : 2U) + "/" + boxed.GetType().Name;
      }
      double Ratio(bool left) => (left ? 'A' : 1.0) / 2;
    }`,'App');
  t.after(()=>app.dispose());
  for (const left of [true,false])
    assert.equal(app.invoke('Run',left),'int/byte?/uint/Double');
  assert.equal(app.invoke('Ratio',true),32.5);
  assert.equal(app.invoke('Ratio',false),0.5);
});

test('the other branch supplies the natural conditional type before assignment',t=>{
  const app = new CSharpInterpreter().create(`
    class Base {}
    class Child : Base {}
    class App {
      int Other => throw new System.Exception("getter should be skipped");
      string Pick(Base b) => "base";
      string Pick(Child c) => "child";
      string Run(bool left) {
        var n = left ? default : Other;
        object box = left ? new() : new Child();
        return n + "/" + box.GetType().Name + "/" + Pick(left ? null : new Base());
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run',true),'0/Child/base');
});

test('default and target-typed new use the typed arm before resolving overloads',t=>{
  const app = new CSharpInterpreter().create(`
    class Base {}
    class Child : Base {}
    class App {
      int calls;
      Base Other() { calls++; return new Child(); }
      string P(Base x) => x == null ? "null" : "base";
      string P(Child x) => "child";
      string P(int n) => "int";
      string P(int? n) => "nullable";
      string Run(bool left) {
        calls = 0;
        return P(left ? default : Other()) + "/" + P(left ? new() : Other()) + "/" +
          P(left ? 1 : default) + "/" + P(left ? default : (int?)2) + "/" + calls;
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run',true),'null/base/int/nullable/0');
  assert.equal(app.invoke('Run',false),'base/base/int/nullable/2');
});

test('both arms must convert to the chosen nullable parameter even if only one executes',t=>{
  const app = new CSharpInterpreter().create(`
    class App {
      string P(int n) => "int";
      string P(int? n) => "int?";
      string P(uint n) => "uint";
      string P(long n) => "long";
      string P(long? n) => "long?";
      string P(double n) => "double";
      string P(object n) => "object";
      string Run(bool left) =>
        P(left ? null : 1) + "/" + P(left ? (int?)null : 2L) + "/" +
        P(left ? (int?)1 : 2U) + "/" + P(left ? (int?)2 : 2.0);
      string Box(bool left) {
        object item = left ? (int?)2 : 2.0;
        return item.GetType().Name;
      }
    }`,'App');
  t.after(()=>app.dispose());
  for (const left of [true,false])
    assert.equal(app.invoke('Run',left),'int?/long?/long?/object');
  assert.equal(app.invoke('Box',true),'Int32');
  assert.equal(app.invoke('Box',false),'Double');
});

test('awaited conditions and arms keep numeric types without starting skipped tasks',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    class App {
      int calls;
      async Task<double> Wide() { calls++; await Task.Yield(); return 3.0; }
      async Task<bool> Test(bool left) { calls += 10; await Task.Yield(); return left; }
      async Task<double> Run(bool left) {
        calls = 0;
        var ratio = (await Test(left) ? 1 : await Wide()) / 2;
        return ratio + calls;
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run',true),10.5);
  assert.equal(await app.invoke('Run',false),12.5);
});
