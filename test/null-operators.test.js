import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

test('a conditional assignment lifts the result and skips indexes and values on a missing receiver',t=>{
  const app = new CSharpInterpreter().create(`
    class Row { public int[] Values = [5]; }
    class App {
      int calls;
      Row Get(bool live) { calls++; return live ? new Row() : null; }
      int Index() { calls += 10; return 0; }
      int Next() { calls += 100; return 3; }
      int Run(bool live) {
        calls = 0;
        var result = Get(live)?.Values[Index()] += Next();
        return calls * 10 + (result.HasValue ? result.Value : 0);
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run',false),10);
  assert.equal(app.invoke('Run',true),1118);
});

test('coalescing selects the static result type without evaluating skipped getters or calls',t=>{
  const app = new CSharpInterpreter().create(`
    class App {
      int calls;
      double Number { get { calls++; return 3.0; } }
      string Pick(int n) => "int";
      string Pick(int? n) => "int?";
      string Pick(long n) => "long";
      string Pick(long? n) => "long?";
      string Run() {
        long Read() { calls++; return 2L; }
        int? x = 1;
        int? y = null;
        var ratio = (x ?? Number) / 2;
        return Pick(x ?? Read()) + Pick(x ?? (long?)3) + Pick(x ?? null) +
          Pick(x ??= 4) + Pick(y ??= (int?)4) + calls + (ratio==0.5 ? "yes" : "no");
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'longlong?int?intint?0yes');
});

test('coalescing keeps fitting constants narrow and boxes the selected underlying value',t=>{
  const app = new CSharpInterpreter().create(`
    class App {
      string Pick(byte n) => "byte";
      string Pick(int n) => "int";
      string Pick(object n) => "object";
      string Run() {
        int? n=1;
        byte? x=3;
        byte? y=null;
        object boxed = n ?? (object)5;
        return Pick(x ?? 1) + Pick(x ?? 400) + Pick(y ?? 1) + Pick(n ?? (object)1) + boxed.GetType().Name;
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'byteintbyteobjectInt32');
});

test('missing overloaded calls use declared argument types without reading the argument',t=>{
  const app = new CSharpInterpreter().create(`
    class Box {
      public int Echo(int n) => n;
      public long Echo(long n) => n;
    }
    class App {
      long Value => throw new System.Exception("getter should be skipped");
      string Pick(long? n) => "long?";
      string Pick(int? n) => "int?";
      string Run() { Box b = null; return Pick(b?.Echo(Value)); }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'long?');
});

test('awaited conditional writes and coalescing keep their result types and short circuit',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    class Row { public int[] Values = [3]; }
    class App {
      int calls;
      async Task<Row> Get(bool live) { await Task.Yield(); calls++; return live ? new Row() : null; }
      async Task<int> Value() { await Task.Yield(); calls+=10; return 2; }
      async Task<double> Number() { await Task.Yield(); calls+=100; return 7.0; }
      string Pick(int n) => "int";
      string Pick(int? n) => "int?";
      async Task<string> Run(bool live) {
        calls = 0;
        var result = (await Get(live))?.Values[0] += await Value();
        int? x = 1;
        var ratio = (x ?? await Number()) / 2;
        var assigned = x ??= await Value();
        return Pick(assigned) + (ratio==0.5 ? "yes" : "no") + (result.HasValue ? result.Value : 0) + "/" + calls;
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run',false),'intyes0/1');
  assert.equal(await app.invoke('Run',true),'intyes5/11');
});
