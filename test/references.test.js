import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, createReference, isReference } from '../src/index.js';

test('invokeWhere checks ref and out storage identity after filtering overloads',t=>{
  const script = new CSharpInterpreter().create(`
    using I = System.Int32;
    class Sample {
      int calls;
      public string Take(out I n) { calls++; n = 2; return "int"; }
      public string Take(out string n) { calls++; n = "ok"; return "string"; }
      public string Next(ref int n) { calls++; n++; return "int"; }
      public string Next(ref object n) { calls++; n = "changed"; return "object"; }
      public void Dynamic(out dynamic n) { n = "ok"; }
      public void Optional(out System.Nullable<int> n) { n = 7; }
      public void OptionalAlias(out I? n) { n = null; }
      public int Count() => calls;
    }`,'Sample');
  t.after(()=>script.dispose());
  const run = (name,cell)=>script.invokeWhere(name,()=>true,cell);
  for (const type of ['Other.Int32','Other.String','dynamic','int?','Unknown']) {
    const cell = createReference(type);
    assert.throws(()=>run('Take',cell),/wrong argument/i);
    assert.throws(()=>cell.get(),/Unassigned/);
  }
  assert.throws(()=>script.invokeWhere('Take',m=>m.parameters[0].type==='string',createReference('int')),/wrong argument/i);
  assert.equal(script.invoke('Count'),0);
  const number = createReference('System.Int32');
  assert.equal(run('Take',number),'int');
  assert.equal(number.get(),2);
  assert.equal(run('Take',createReference('System.String')),'string');
  const input = createReference('dynamic',1);
  assert.equal(run('Next',input),'object');
  assert.equal(input.get(),'changed');
  const output = createReference('object');
  run('Dynamic',output);
  assert.equal(output.get(),'ok');
  const optional = createReference('int?');
  run('Optional',optional);
  assert.equal(optional.get(),7);
  const alias = createReference('System.Nullable<System.Int32>');
  run('OptionalAlias',alias);
  assert.equal(alias.get(),null);
});

test('by-reference signatures retain script aliases and qualified opaque type names',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using Item = Left.Record;
    using System.Collections.Generic;
    namespace Left { class Record {} }
    namespace Right { class Record {} }
    class Sample {
      public int Read(out Item item) { item = null; return 1; }
      public int Read(out Right.Record item) { item = null; return 2; }
      public void Items(out List<int> items) { items = null; }
      public void Numbers(out int[] values) { values = null; }
      public void Opaque(out Vendor.Token item) { item = null; }
    }`,'Sample');
  t.after(()=>script.dispose());
  const run = (name,type)=>script.invokeWhere(name,()=>true,createReference(type));
  assert.equal(run('Read','Left.Record'),1);
  assert.equal(run('Read','Right.Record'),2);
  run('Items','System.Collections.Generic.List<System.Int32>');
  run('Numbers','System.Int32[]');
  run('Opaque','Vendor.Token');
  for (const [name,type] of [['Read','Missing.Record'],['Items','Other.List<int>'],
    ['Numbers','Other.Int32[]'],['Opaque','Other.Token'],['Opaque','Token']])
    assert.throws(()=>run(name,type),/wrong argument/i);
});

test('ref struct copies duplicate bindings without copying or reading the referenced data',()=>{
  const instance = new CSharpInterpreter().create(`
    ref struct Slot {
      public ref int Value;
      public Slot(ref int n) { Value = ref n; }
    }
    class App {
      int Run() {
        int x=1, y=2;
        var a = new Slot(ref x);
        var b = a;
        a.Value++;
        if (b.Value != 2) return -1;
        b.Value = ref y;
        b.Value += 5;
        a.Value++;
        return x * 10 + y;
      }
      int Empty() {
        Slot a = default;
        Slot b = a;
        try { return b.Value; } catch (System.NullReferenceException) { return 7; }
      }
    }`,'App');
  assert.equal(instance.invoke('Run'),37);
  assert.equal(instance.invoke('Empty'),7);
  instance.dispose();
});

test('readonly ref restricts reassignment, ref readonly restricts writes',()=>{
  const instance = new CSharpInterpreter().create(`
    ref struct Slot {
      public readonly ref int Fixed;
      public ref readonly int View;
      public Slot(ref int n) { Fixed=ref n; View=ref n; }
    }
    class App {
      int Run() {
        int x=2,y=4;
        var slot=new Slot(ref x);
        slot.Fixed++;
        slot.View=ref y;
        y++;
        return slot.Fixed*10 + slot.View;
      }
      void BadWrite() { int x=2; var slot=new Slot(ref x); slot.View=5; }
      void BadRebind() { int x=2,y=3; var slot=new Slot(ref x); slot.Fixed=ref y; }
    }`,'App');
  assert.equal(instance.invoke('Run'),35);
  assert.throws(()=>instance.invoke('BadWrite'),/Invalid assignment/);
  assert.throws(()=>instance.invoke('BadRebind'),/reassignable/);
  instance.dispose();
});

test('writable ref returns evaluate receivers once and ref conditionals select one location',()=>{
  const instance = new CSharpInterpreter().create(`
    class App {
      int x, y, calls;
      ref int Get() { calls++; return ref x; }
      ref int Choose(bool first) => ref (first ? ref x : ref y);
      int Run() {
        Get() = 1;
        Get() += 2;
        Get()++;
        (x > 2 ? ref y : ref x) = 7;
        Choose(false)++;
        return x * 100 + y * 10 + calls;
      }
    }`);
  assert.equal(instance.invoke('Run'),483);
  instance.dispose();
});

test('rebinding a local ref preserves the locations held by other aliases',()=>{
  const instance = new CSharpInterpreter().create(`
    class App {
      int[] data = [1,2];
      ref readonly int Read() => ref data[0];
      int Bad() { Read() = 9; return 0; }
      int Run() {
        ref int At(int i) => ref data[i];
        ref int a = ref At(0);
        ref int b = ref a;
        a = ref At(1);
        a += 3;
        b++;
        return data[0] * 10 + data[1];
      }
    }`);
  assert.throws(()=>instance.invoke('Bad'),/writable ref return/);
  assert.equal(instance.invoke('Run'),25);
  instance.dispose();
});

test('ref properties and readonly method aliases observe the same storage',()=>{
  const instance = new CSharpInterpreter().create(`
    class App {
      int number;
      ref int Current => ref number;
      ref readonly int View => ref number;
      ref readonly int Read() => ref View;
      int Run() {
        ref readonly int snapshot = ref Read();
        Current = 11;
        Current++;
        return snapshot;
      }
    }`);
  assert.equal(instance.invoke('Run'),12);
  instance.dispose();
});

test('typed ref and out arguments retain host storage across calls and disposal', () => {
  const script = new CSharpInterpreter().create(`
    class Sample {
      int Update(ref int count, out string text) {
        count += 3;
        text = $"Count {count}";
        return count;
      }
    }`);
  const count = createReference('System.Int32', 4);
  const text = createReference('string');
  assert.equal(count.modifier,'ref');
  assert.equal(text.modifier,'out');
  assert.throws(()=>text.get(),/Unassigned/);
  assert.equal(script.invoke('Update',count,text),7);
  assert.equal(text.get(),'Count 7');
  count.set(11);
  script.invoke('Update',count,text);
  script.dispose();
  assert.equal(count.get(),14);
  assert.equal(text.get(),'Count 14');
});

test('script arguments expose live typed aliases to host methods and expire with the instance', () => {
  let retained;
  const script = new CSharpInterpreter({globals:{
    Read(input,output) {
      assert.equal(isReference(input), true);
      assert.equal(isReference(output), true);
      assert.equal(input.type,'int');
      assert.equal(input.modifier,'ref');
      assert.equal(output.type,'string');
      assert.equal(output.modifier,'out');
      assert.throws(()=>output.get(),/Unassigned/);
      input.set(input.get()+1);
      output.set('ok');
      retained=input;
    }
  }}).create(`
    class Sample {
      string Run() {
        int count = 8;
        Read(ref count, out string status);
        return $"{status} {count}";
      }
    }`);
  assert.equal(script.invoke('Run'),'ok 9');
  assert.equal(retained.get(),9);
  script.dispose();
  assert.throws(()=>retained.get(),/disposed/);
  assert.throws(()=>retained.set(1),/disposed/);
});

test('incompatible modes and forged references are rejected without reading their properties', () => {
  let effects = 0;
  const fake = {
    get [Symbol.for('csharp.ref')]() { effects++; return true; },
    get() { effects++; },
    set() { effects++; }
  };
  const script = new CSharpInterpreter().create('class C { void M(ref int n) { n++; } }');
  assert.equal(isReference(fake),false);
  assert.equal(isReference(null),false);
  assert.throws(()=>script.invoke('M',fake),/wrong argument/);
  assert.throws(()=>script.invoke('M',createReference('int')),/wrong argument/);
  assert.throws(()=>script.invoke('M',createReference('string','4')),/wrong argument/);
  assert.equal(effects,0);
});

test('reference validation preserves the last good value and keeps API methods hidden', () => {
  const count = createReference('byte',9);
  assert.equal(Object.isFrozen(count),true);
  assert.deepEqual(Object.keys(count),[]);
  assert.throws(()=>count.set(256), RangeError);
  assert.throws(()=>count.set('1'), TypeError);
  assert.throws(()=>createReference('void'), TypeError);
  assert.throws(()=>createReference('int',null), TypeError);
  assert.equal(createReference('int?',null).get(),null);
  assert.equal(count.get(),9);
  const script = new CSharpInterpreter({globals:{Count:count}}).create('class C { void M() => Count.set(42); }');
  assert.throws(()=>script.invoke('M'), /References require/);
  assert.equal(count.get(),9);
});

test('a script can forward host references through another script method to CLR out/ref APIs', () => {
  const script = new CSharpInterpreter().create(`
    class Sample {
      bool Parse(out int n) => int.TryParse("23", out n);
      void Run(ref int[] items, out int n) {
        Parse(out n);
        Array.Resize(ref items, 3);
        items[2] = n;
      }
    }`);
  const array = createReference('int[]',[4,5]);
  const number = createReference('int');
  script.invoke('Run',array,number);
  assert.deepEqual(array.get(),[4,5,23]);
  assert.equal(number.get(),23);
});
